// Build-time settings for the static export (output: "export", Cloudflare Pages).
//
// Next.js inlines `NEXT_PUBLIC_*` values into the bundle when it builds, so the
// API address is chosen here, at build time, and not read from the server. Used
// by next.config.ts (imported under Node ESM) and by the tests.

import { existsSync } from "node:fs";
import path from "node:path";

export const PRODUCTION_API_URL = "https://api.barrels.gd";
export const STAGING_API_URL = "https://api.staging.barrels.gd";

const TRAILING_SLASHES = /\/+$/u;

/**
 * The scripts that run here use `import.meta.main`, which Node added in 24.2.
 * On an older Node it is undefined, so `if (import.meta.main)` would skip the
 * whole script without an error. Call this first to fail loudly instead.
 * `hasImportMeta` is `typeof import.meta.main === "boolean"` in the caller.
 */
export function assertNodeRuntime(version, hasImportMeta) {
  const major = Number(String(version).split(".")[0]);
  if (!(major >= 24 && hasImportMeta)) {
    throw new Error(
      `Requires Node.js 24.2 or later (import.meta.main); found ${version}. Pages builds set NODE_VERSION=24.`
    );
  }
}

/**
 * Loads the env files `next build` reads, for the Node scripts that run after it
 * (pages-headers.mjs, verify-static-export.mjs), so they see the same
 * `NEXT_PUBLIC_*` values Next inlined. Same files and order as Next for a
 * production build, first match wins; a variable already in `env` (the shell, or
 * the Pages build settings) is never overridden, as in Next.
 */
export function loadBuildEnv(root, env = process.env) {
  const files = [
    ".env.production.local",
    ".env.local",
    ".env.production",
    ".env",
  ];
  for (const name of files) {
    const file = path.join(root, name);
    if (existsSync(file)) {
      const before = { ...env };
      process.loadEnvFile(file);
      // loadEnvFile writes to process.env; keep a caller-supplied env in step.
      if (env !== process.env) {
        for (const [key, value] of Object.entries(process.env)) {
          if (!(key in before)) {
            env[key] = value;
          }
        }
      }
    }
  }
}

/**
 * The FastAPI origin the browser calls, chosen when the site is built.
 *
 * - `NEXT_PUBLIC_API_URL` when it is set (local development points it at
 *   http://localhost:8000).
 * - Otherwise production when Cloudflare Pages builds its production branch
 *   (`CF_PAGES_BRANCH=main`), and the staging API for every other build
 *   (preview deployments and local builds).
 */
export function apiBaseUrl(env) {
  const explicit = env.NEXT_PUBLIC_API_URL?.trim();
  if (explicit) {
    return explicit.replace(TRAILING_SLASHES, "");
  }
  return env.CF_PAGES_BRANCH === "main" ? PRODUCTION_API_URL : STAGING_API_URL;
}

const INLINED_API = /\("NEXT_PUBLIC_API_URL"\)\?\?"([^"]*)"/gu;

/**
 * Checks the API origin the client chunks inlined (the fallback after
 * `readPublicEnv("NEXT_PUBLIC_API_URL")` in src/lib/env.ts), not any mention of an
 * origin: the service catalogue names both API origins in every bundle. A production
 * Pages build (`CF_PAGES_BRANCH=main`) must carry exactly the production origin,
 * whatever `NEXT_PUBLIC_API_URL` says. Returns a problem text, or null.
 */
export function inlinedApiProblem(chunkTexts, env) {
  const expected =
    env.CF_PAGES_BRANCH === "main" ? PRODUCTION_API_URL : apiBaseUrl(env);
  const found = new Set(
    chunkTexts.flatMap((text) =>
      [...text.matchAll(INLINED_API)].map((match) => match[1])
    )
  );
  if (found.size === 0) {
    return "no client chunk inlines NEXT_PUBLIC_API_URL (src/lib/env.ts changed shape?)";
  }
  if (found.size > 1 || !found.has(expected)) {
    return `the client chunks inline the API origin ${[...found].join(", ")}, expected ${expected} (set NEXT_PUBLIC_API_URL in the shell or the Pages variables: a value only in .env.local reaches the bundle but not the scripts)`;
  }
  return null;
}
