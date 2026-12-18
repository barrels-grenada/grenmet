#!/usr/bin/env node
// Adds the staging browser gate to a phone app's static export. Run from the
// app folder after the build: `... && pwa-kit-staging-gate`.
//
// Staging only. The gate is added when the build is the Pages `staging` branch
// (CF_PAGES=1, CF_PAGES_BRANCH=staging) or STAGING_GATE=1 (the Events scanner's
// direct upload to its staging project). Every other build, production above
// all, is left exactly as built: no worker, no extra header. A build that asks
// for the gate while pointed at the production API is refused.
//
// It writes `out/_worker.js` (basic auth, see staging-gate-worker.mjs) and
// adds `X-Robots-Tag: noindex, nofollow` to `out/_headers`. The password is
// never read here: the Pages project holds it as `STAGING_BASIC_AUTH`.

import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (typeof import.meta.main !== "boolean") {
  throw new Error(
    `Requires Node.js 24.2 or later; found ${process.version}. Pages builds set NODE_VERSION=24.`
  );
}

const PRODUCTION_API = "https://api.barrels.gd";
export const NOINDEX_LINE = "  X-Robots-Tag: noindex, nofollow";
const WORKER = fileURLToPath(
  new URL("./staging-gate-worker.mjs", import.meta.url)
);

/** True when this build is a staging build that must be gated. */
export function isStagingBuild(env) {
  return (
    env.STAGING_GATE === "1" ||
    (env.CF_PAGES === "1" && env.CF_PAGES_BRANCH === "staging")
  );
}

/** `_headers` text with a noindex header for every path, added once. */
export function headersWithNoindex(headers) {
  if (headers.includes("X-Robots-Tag")) {
    return headers;
  }
  return `${headers.trimEnd()}\n\n/*\n${NOINDEX_LINE}\n`;
}

/** Gates `appDir/out`. Returns false when the build is not a staging build. */
export function applyStagingGate(appDir, env) {
  if (!isStagingBuild(env)) {
    return false;
  }
  const api = (env.NEXT_PUBLIC_API_URL ?? env.VITE_API_URL ?? "").trim();
  if (api === PRODUCTION_API) {
    throw new Error(
      "refusing to gate a build that calls the production API; a staging build uses https://api.staging.barrels.gd"
    );
  }
  const out = resolve(appDir, "out");
  const headers = resolve(out, "_headers");
  if (!existsSync(headers)) {
    throw new Error(`${headers} is missing; run the build first`);
  }
  copyFileSync(WORKER, resolve(out, "_worker.js"));
  writeFileSync(headers, headersWithNoindex(readFileSync(headers, "utf8")));
  return true;
}

if (import.meta.main) {
  try {
    const gated = applyStagingGate(process.cwd(), process.env);
    console.log(
      gated
        ? "out/_worker.js: staging basic-auth gate added; noindex set"
        : "not a staging build: no gate added"
    );
  } catch (error) {
    console.error(`pwa-kit-staging-gate: ${error.message}`);
    process.exit(1);
  }
}
