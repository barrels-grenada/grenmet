import { isTestCopy } from "../../../packages/ui/src/lib/staging-address.ts";

// Which FastAPI origin a build talks to (#2183). Production only when the build
// is the production branch; every preview, branch and local build calls staging,
// so dev code never posts to production data.
export const PRODUCTION_API_ORIGIN = "https://api.barrels.gd";
export const STAGING_API_ORIGIN = "https://api.staging.barrels.gd";

// Cloudflare Pages sets CF_PAGES_BRANCH (Vercel is exited, so VERCEL_ENV is no
// longer read). Unset or anything else means not production.
export function apiOriginFor(env) {
  const production = (env.CF_PAGES_BRANCH ?? "").trim() === "main";
  return production ? PRODUCTION_API_ORIGIN : STAGING_API_ORIGIN;
}

// The CSP in vercel.json (still the one place the header list lives) names the production API; swap in the build's origin.
export function cspForApi(csp, origin) {
  return csp.replaceAll(PRODUCTION_API_ORIGIN, origin);
}

// Whether this build's links go to the staging apps: every Pages branch but main.
export function isTestBuild(env) {
  return isTestCopy((env.CF_PAGES_BRANCH ?? "").trim());
}
