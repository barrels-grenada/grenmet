// The body of /runtime-env.js for the static export.
//
// The container reads its public settings from its own environment when it
// starts, so one image serves staging and production (issue #1019). A Pages
// build writes the same file into out/ from its build variables. Node
// built-ins only: the runner image has no node_modules.
//
// Keep PUBLIC_ENV_KEYS and the output shape the same as
// packages/ui/src/lib/public-env.ts (runtime-env.test.mjs compares them).

export const PUBLIC_ENV_KEYS = [
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_API_URL",
  "NEXT_PUBLIC_ENVIRONMENT",
  "NEXT_PUBLIC_SENTRY_DSN",
  "NEXT_PUBLIC_SENTRY_ENVIRONMENT",
  "NEXT_PUBLIC_RELEASE",
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
  "NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY",
  "NEXT_PUBLIC_GMS_APP_URL",
  "NEXT_PUBLIC_FUNNEL_ANALYTICS_KEY",
  "NEXT_PUBLIC_FUNNEL_ANALYTICS_HOST",
  "NEXT_PUBLIC_FUNNEL_ANALYTICS_ENABLED",
  "NEXT_PUBLIC_POSTHOG_KEY",
  "NEXT_PUBLIC_POSTHOG_HOST",
];

const LESS_THAN = /</gu;
// PostHog's public project keys start with `phc_`; anything else is never sent.
const POSTHOG_PROJECT_KEY = /^phc_[A-Za-z0-9_]{8,128}$/u;

function publishable(key, value) {
  return (
    key !== "NEXT_PUBLIC_POSTHOG_KEY" ||
    value === "" ||
    POSTHOG_PROJECT_KEY.test(value.trim())
  );
}

/** Only the listed public keys, never anything else from `source`. */
export function publicEnvScript(source) {
  const values = {};
  for (const key of PUBLIC_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined && publishable(key, value)) {
      values[key] = value;
    }
  }
  const json = JSON.stringify(values).replace(LESS_THAN, "\\u003c");
  return `window.__BARRELS_PUBLIC_ENV__=Object.freeze(${json});window.dispatchEvent(new Event("barrels:public-env"));`;
}
