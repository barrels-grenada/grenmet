import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AppTokenError, getToken, NO_KEY_CODE, signJwt } from "./app-token.mjs";

const SCRIPT = fileURLToPath(new URL("./app-token.mjs", import.meta.url));
const WRAPPER = fileURLToPath(new URL("./gh-as-app", import.meta.url));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NO_KEY = /no GitHub App key/u;
const WARNING = /WARNING no App token/u;
const STOPPED =
  /^gh-as-app: stopped, no App token, gh was not run; see docs\/agents\/workflow\.md/u;
const REFUSED = /HTTP 401/u;
const BEARER = /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/u;
const PLAIN_GH = /gh token=none args=pr list/u;
const CACHED_GH = /gh token=ghs_test_cached args=pr list/u;
const NO_TOKEN = /gh token=none/u;
const APP_OFF = /GRENMET_FACTORY_APP=off/u;

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const KEY_PEM = privateKey.export({ format: "pem", type: "pkcs8" });

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "app-token-"));
  const configDir = join(root, "config");
  const cacheDir = join(root, "cache");
  mkdirSync(configDir);
  writeFileSync(join(configDir, "barrels-factory.pem"), KEY_PEM, {
    mode: 0o600,
  });
  writeFileSync(
    join(configDir, "barrels-factory.json"),
    JSON.stringify({ app_id: 4242, installation_id: 77 })
  );
  return { cacheDir, configDir, root };
}

function fakeFetch(calls, { expiresInMs = HOUR, status = 200, now }) {
  return (url, init) => {
    calls.push({ init, url });
    return Promise.resolve({
      json: () =>
        Promise.resolve({
          expires_at: new Date(now + expiresInMs).toISOString(),
          token: `ghs_test_token_${calls.length}`,
        }),
      ok: status === 200,
      status,
    });
  };
}

test("signJwt makes an RS256 token GitHub can verify", () => {
  const now = 1_800_000_000_000;
  const jwt = signJwt({ appId: 4242, nowMs: now, privateKey: KEY_PEM });
  const [header, payload, signature] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), {
    alg: "RS256",
    typ: "JWT",
  });
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  assert.equal(claims.iss, "4242");
  assert.ok(claims.exp - claims.iat <= 10 * 60, "GitHub allows 10 minutes");
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${header}.${payload}`);
  assert.ok(verifier.verify(publicKey, Buffer.from(signature, "base64url")));
});

test("mints a token, caches it at 0600 and reuses it", async () => {
  const { cacheDir, configDir, root } = workspace();
  try {
    const now = Date.now();
    const calls = [];
    const fetchImpl = fakeFetch(calls, { now });
    const first = await getToken({
      cacheDir,
      configDir,
      fetchImpl,
      nowMs: now,
    });
    assert.equal(first, "ghs_test_token_1");
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "https://api.github.com/app/installations/77/access_tokens"
    );
    assert.equal(calls[0].init.method, "POST");
    assert.match(calls[0].init.headers.Authorization, BEARER);
    const cacheFile = join(cacheDir, "token-77.json");
    assert.equal(statSync(cacheFile).mode % 0o1000, 0o600);
    const again = await getToken({
      cacheDir,
      configDir,
      fetchImpl,
      nowMs: now + 30 * MINUTE,
    });
    assert.equal(again, first);
    assert.equal(calls.length, 1, "reused, no second request");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("refreshes when less than 5 minutes remain", async () => {
  const { cacheDir, configDir, root } = workspace();
  try {
    const now = Date.now();
    const calls = [];
    const fetchImpl = fakeFetch(calls, { now });
    await getToken({ cacheDir, configDir, fetchImpl, nowMs: now });
    const next = await getToken({
      cacheDir,
      configDir,
      fetchImpl,
      nowMs: now + HOUR - 4 * MINUTE,
    });
    assert.equal(next, "ghs_test_token_2");
    assert.equal(calls.length, 2);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a damaged cache is replaced, deleting the cache forces a new token", async () => {
  const { cacheDir, configDir, root } = workspace();
  try {
    const now = Date.now();
    const calls = [];
    const fetchImpl = fakeFetch(calls, { now });
    mkdirSync(cacheDir);
    writeFileSync(join(cacheDir, "token-77.json"), "not json");
    assert.equal(
      await getToken({ cacheDir, configDir, fetchImpl, nowMs: now }),
      "ghs_test_token_1"
    );
    rmSync(join(cacheDir, "token-77.json"));
    assert.equal(
      await getToken({ cacheDir, configDir, fetchImpl, nowMs: now }),
      "ghs_test_token_2"
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("a refused mint throws code 3 and caches nothing", async () => {
  const { cacheDir, configDir, root } = workspace();
  try {
    const now = Date.now();
    const fetchImpl = fakeFetch([], { now, status: 401 });
    await assert.rejects(
      getToken({ cacheDir, configDir, fetchImpl, nowMs: now }),
      (error) =>
        error instanceof AppTokenError &&
        error.code === 3 &&
        REFUSED.test(error.message)
    );
    assert.equal(existsSync(join(cacheDir, "token-77.json")), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("without a key the CLI exits with its own code and a clear message", () => {
  const { root } = workspace();
  try {
    const empty = join(root, "empty");
    mkdirSync(empty);
    const result = spawnSync("node", [SCRIPT], {
      encoding: "utf8",
      env: {
        ...process.env,
        GRENMET_FACTORY_CACHE_DIR: join(root, "cache"),
        GRENMET_FACTORY_CONFIG_DIR: empty,
      },
    });
    assert.equal(result.status, NO_KEY_CODE);
    assert.match(result.stderr, NO_KEY);
    assert.equal(result.stdout, "");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

// gh-as-app, with a fake gh on PATH that reports which token it got.
function runWrapper(env, after = () => undefined) {
  const { root } = workspace();
  const bin = join(root, "bin");
  mkdirSync(bin);
  const fake = join(bin, "gh");
  writeFileSync(
    fake,
    ["#!/bin/sh", 'echo "gh token=$' + '{GH_TOKEN:-none} args=$*"', ""].join(
      "\n"
    )
  );
  chmodSync(fake, 0o755);
  const result = spawnSync("bash", [WRAPPER, "pr", "list"], {
    encoding: "utf8",
    env: {
      ...process.env,
      GH_TOKEN: "",
      PATH: `${bin}:${process.env.PATH}`,
      ...env(root),
    },
  });
  after(root);
  rmSync(root, { force: true, recursive: true });
  return result;
}

test("gh-as-app falls back to plain gh with a warning when no key exists", () => {
  const result = runWrapper((root) => ({
    GRENMET_FACTORY_CACHE_DIR: join(root, "cache"),
    GRENMET_FACTORY_CONFIG_DIR: join(root, "none"),
  }));
  assert.equal(result.status, 0);
  assert.match(result.stdout, PLAIN_GH);
  assert.match(result.stderr, WARNING);
});

// Answers 401 instead of GitHub; `before` runs while the token is being made.
const refusing = (before = "") =>
  `--import=data:text/javascript,${encodeURIComponent(
    `import{rmSync}from"node:fs";globalThis.fetch=async()=>{${before};return{ok:false,status:401}}`
  )}`;

test("gh-as-app stops when GitHub refuses a token for the key", () => {
  const result = runWrapper((root) => ({
    GRENMET_FACTORY_CACHE_DIR: join(root, "cache"),
    GRENMET_FACTORY_CONFIG_DIR: join(root, "config"),
    NODE_OPTIONS: refusing(),
  }));
  assert.equal(result.status, 3);
  assert.equal(result.stdout, "", "gh never ran");
  assert.match(result.stderr, STOPPED);
  assert.match(result.stderr, REFUSED);
});

test("gh-as-app stops when the key folder cannot be read", () => {
  const result = runWrapper(
    (root) => {
      chmodSync(join(root, "config"), 0o000);
      return {
        GRENMET_FACTORY_CACHE_DIR: join(root, "cache"),
        GRENMET_FACTORY_CONFIG_DIR: join(root, "config"),
        NODE_OPTIONS: refusing(),
      };
    },
    (root) => chmodSync(join(root, "config"), 0o700)
  );
  assert.equal(result.status, 3);
  assert.equal(result.stdout, "", "gh never ran");
  assert.match(result.stderr, STOPPED);
});

test("gh-as-app stops when the key disappears while the token is made", () => {
  const result = runWrapper((root) => {
    const key = join(root, "config", "barrels-factory.pem");
    return {
      GRENMET_FACTORY_CACHE_DIR: join(root, "cache"),
      GRENMET_FACTORY_CONFIG_DIR: join(root, "config"),
      NODE_OPTIONS: refusing(`rmSync(${JSON.stringify(key)})`),
    };
  });
  assert.equal(result.status, 3);
  assert.equal(result.stdout, "", "gh never ran");
  assert.match(result.stderr, STOPPED);
  assert.match(result.stderr, REFUSED);
});

test("gh-as-app stops when the key is there but its ids are not", () => {
  const result = runWrapper((root) => {
    rmSync(join(root, "config", "barrels-factory.json"));
    return {
      GRENMET_FACTORY_CACHE_DIR: join(root, "cache"),
      GRENMET_FACTORY_CONFIG_DIR: join(root, "config"),
    };
  });
  assert.equal(result.status, 3);
  assert.equal(result.stdout, "", "gh never ran");
  assert.match(result.stderr, STOPPED);
});

test("gh-as-app uses a cached App token when one is valid", () => {
  const result = runWrapper((root) => {
    const cacheDir = join(root, "cache");
    mkdirSync(cacheDir);
    writeFileSync(
      join(cacheDir, "token-77.json"),
      JSON.stringify({
        expires_at: new Date(Date.now() + HOUR).toISOString(),
        token: "ghs_test_cached",
      })
    );
    return {
      GRENMET_FACTORY_CACHE_DIR: cacheDir,
      GRENMET_FACTORY_CONFIG_DIR: join(root, "config"),
    };
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, CACHED_GH);
  assert.equal(result.stderr, "");
});

test("GRENMET_FACTORY_APP=off skips the App", () => {
  const result = runWrapper((root) => ({
    GRENMET_FACTORY_APP: "off",
    GRENMET_FACTORY_CONFIG_DIR: join(root, "config"),
  }));
  assert.match(result.stdout, NO_TOKEN);
  assert.match(result.stderr, APP_OFF);
});
