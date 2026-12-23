#!/usr/bin/env node
// Prints a GitHub App installation token for the agent identity `barrels-factory`
// (ADR-0084) on stdout, so agents act on GitHub as the App, not as the owner:
//
//   GH_TOKEN=$(node scripts/agents/app-token.mjs) gh pr list
//   scripts/agents/gh-as-app pr list        # the same, with a fallback
//
// The private key and the app/installation ids live outside every repo:
//   ~/.config/grenmet-factory/barrels-factory.pem   (mode 0600)
//   ~/.config/grenmet-factory/barrels-factory.json  ({ "app_id", "installation_id" })
// A token lasts one hour. It is cached in a 0600 file under
// ~/.cache/grenmet-factory/ and reused until 5 minutes before it expires.
//
// Exit codes: 0 token printed; 20 there is certainly no key (only then does
// gh-as-app fall back to the owner's gh login); 2 the config is missing or bad;
// 3 anything else, such as an unreadable folder or a refused token.
// The key and the token are never written to stderr or any log.
// Overrides for tests: GRENMET_FACTORY_CONFIG_DIR, GRENMET_FACTORY_CACHE_DIR.

import { createSign } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// Not a code that node itself exits with.
export const NO_KEY_CODE = 20;
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const API = "https://api.github.com";
const KEY_FILE = "barrels-factory.pem";
const CONFIG_FILE = "barrels-factory.json";

export class AppTokenError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function base64url(input) {
  return Buffer.from(input).toString("base64url");
}

export function signJwt({ appId, privateKey, nowMs }) {
  const now = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: String(appId) })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(privateKey).toString("base64url")}`;
}

/** True only when the folder does not exist, or can be read and has no key. */
function certainlyNoKey(configDir) {
  try {
    lstatSync(configDir);
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
  return !readdirSync(configDir).includes(KEY_FILE);
}

export function loadConfig(configDir) {
  const keyPath = join(configDir, KEY_FILE);
  const configPath = join(configDir, CONFIG_FILE);
  if (certainlyNoKey(configDir)) {
    throw new AppTokenError(
      `no GitHub App key: expected ${keyPath}. See ADR-0084.`,
      NO_KEY_CODE
    );
  }
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    throw new AppTokenError(`${configPath} is missing or not valid JSON`, 2);
  }
  if (!(config.app_id && config.installation_id)) {
    throw new AppTokenError(
      `${configPath} needs app_id and installation_id`,
      2
    );
  }
  return {
    appId: config.app_id,
    installationId: config.installation_id,
    privateKey: readFileSync(keyPath, "utf8"),
  };
}

function readCache(cacheFile, nowMs) {
  try {
    const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
    const expiresAt = Date.parse(cached.expires_at);
    if (
      typeof cached.token === "string" &&
      cached.token !== "" &&
      expiresAt - REFRESH_MARGIN_MS > nowMs
    ) {
      return cached.token;
    }
  } catch {
    // Missing or damaged cache: mint a new token.
  }
  return null;
}

function writeCache(cacheDir, cacheFile, value) {
  mkdirSync(cacheDir, { mode: 0o700, recursive: true });
  const temporary = `${cacheFile}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, cacheFile);
}

export async function getToken({
  configDir,
  cacheDir,
  fetchImpl = fetch,
  nowMs = Date.now(),
}) {
  const config = loadConfig(configDir);
  const cacheFile = join(cacheDir, `token-${config.installationId}.json`);
  const cached = readCache(cacheFile, nowMs);
  if (cached) {
    return cached;
  }
  const jwt = signJwt({
    appId: config.appId,
    nowMs,
    privateKey: config.privateKey,
  });
  let response;
  try {
    response = await fetchImpl(
      `${API}/app/installations/${config.installationId}/access_tokens`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${jwt}`,
          "User-Agent": "barrels-factory-token",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        method: "POST",
      }
    );
  } catch (error) {
    throw new AppTokenError(
      `could not reach GitHub to mint a token: ${error.message}`,
      3
    );
  }
  if (!response.ok) {
    throw new AppTokenError(
      `GitHub refused to mint an installation token (HTTP ${response.status}); the App may be suspended or the key rotated`,
      3
    );
  }
  const body = await response.json();
  if (!(body.token && body.expires_at)) {
    throw new AppTokenError("GitHub's token reply had no token", 3);
  }
  writeCache(cacheDir, cacheFile, {
    expires_at: body.expires_at,
    token: body.token,
  });
  return body.token;
}

export function defaultDirs(env = process.env) {
  return {
    cacheDir:
      env.GRENMET_FACTORY_CACHE_DIR ??
      join(homedir(), ".cache", "grenmet-factory"),
    configDir:
      env.GRENMET_FACTORY_CONFIG_DIR ??
      join(homedir(), ".config", "grenmet-factory"),
  };
}

async function main() {
  try {
    const token = await getToken(defaultDirs());
    process.stdout.write(`${token}\n`);
  } catch (error) {
    process.stderr.write(`app-token: ${error.message}\n`);
    process.exitCode = error instanceof AppTokenError ? error.code : 3;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
