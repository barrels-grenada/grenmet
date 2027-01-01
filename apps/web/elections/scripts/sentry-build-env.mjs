// Error reporting settings for the static export, read when the site is built.
//
// Cloudflare Pages names the branch and commit it builds. The environment and
// release come from those, so the Pages project needs one variable to switch
// error reporting on: NEXT_PUBLIC_SENTRY_DSN. Without it nothing is sent. A
// value set in the build settings always wins.

const ENVIRONMENT_OF_BRANCH = { main: "production", staging: "staging" };

/** The `NEXT_PUBLIC_*` values that the build must inline; empty when there are none to add. */
export function sentryBuildEnv(env) {
  const branch = env.CF_PAGES_BRANCH?.trim();
  const commit = env.CF_PAGES_COMMIT_SHA?.trim();
  const environment =
    env.NEXT_PUBLIC_SENTRY_ENVIRONMENT?.trim() ||
    (branch && (ENVIRONMENT_OF_BRANCH[branch] ?? "preview"));
  // Same form as every other app's release (docs/operations/analytics-monitoring.md).
  const release =
    env.NEXT_PUBLIC_RELEASE?.trim() || (commit && `sha-${commit}`);
  return {
    ...(environment && { NEXT_PUBLIC_SENTRY_ENVIRONMENT: environment }),
    ...(release && { NEXT_PUBLIC_RELEASE: release }),
  };
}
