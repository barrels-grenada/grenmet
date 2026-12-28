import { env } from "@/lib/env";

/**
 * Account pages that moved to account.barrels.gd (ADR-0057). Only these fixed
 * paths can be built, so a link or redirect made here is never an open redirect.
 */
export const ACCOUNT_PAGE_PATHS = [
  "/",
  "/access",
  "/apps",
  "/delete-account",
  "/organisations",
  "/organisations/accept",
  "/organisations/join",
  "/rewards",
  "/security",
  "/security/password",
  "/security/sessions",
  "/tickets",
  "/welcome/work",
  "/work",
] as const;

export type AccountPagePath = (typeof ACCOUNT_PAGE_PATHS)[number];

/**
 * An organisation's own pages (rewards, venue code). The caller must have
 * checked every id with `isOrganisationPathId`, so only `[A-Za-z0-9_-]` reaches
 * the path and the host and the leading segments stay fixed.
 */
export type AccountOrganisationPath = `/organisations/${string}`;

/** Organisation and venue ids are `org_<hex>`, slugs or UUIDs: letters, digits, `_` and `-`. */
const PATH_ID = /^[A-Za-z0-9_-]{1,64}$/u;

export function isOrganisationPathId(value: string): boolean {
  return PATH_ID.test(value);
}

/** The account app's dev port (docs/ports.md); used only in development. */
const DEV_ACCOUNT_URL = "http://localhost:3018";

const SWITCH_ON = new Set(["1", "true"]);
const SWITCH_OFF = new Set(["0", "false"]);

/**
 * Whether account sign-in is configured (#2307). The account app cannot finish
 * a sign-in without its client secret, so while that is missing the moved pages
 * would be unreachable: auth must keep the visitor here instead. Auth never
 * reads the secret. The deploy compose passes ACCOUNT_SSO_ENABLED=true only
 * when the secret is set. An explicit value wins; unset or empty means on in
 * development (like the local account port) and off everywhere else.
 */
export function accountSsoEnabled(): boolean {
  const value = env.ACCOUNT_SSO_ENABLED?.trim().toLowerCase() ?? "";
  if (SWITCH_ON.has(value)) return true;
  if (SWITCH_OFF.has(value)) return false;
  return env.NODE_ENV === "development";
}

/**
 * Absolute URL of a moved account page, or null when account sign-in is not
 * configured or no account host is known. Production must set ACCOUNT_APP_URL:
 * a redirect built from a guess would be cached by browsers, so callers answer
 * an error instead of redirecting.
 */
export function accountPageUrl(
  path: AccountPagePath | AccountOrganisationPath
): string | null {
  if (!accountSsoEnabled()) return null;
  const base =
    env.ACCOUNT_APP_URL ??
    (env.NODE_ENV === "development" ? DEV_ACCOUNT_URL : undefined);
  return base ? new URL(path, base).toString() : null;
}

/**
 * The same page for the account that is signed in here. It goes through the account
 * app's own sign-in: that app keeps its own session, which can be of another person.
 * Also when `account` is not known (null): the sign-in then finds out who it is.
 */
export function accountPageUrlFor(
  account: string | null,
  path: AccountPagePath
): string | null {
  const page = accountPageUrl(path);
  if (!page) return null;
  const start = new URL("/auth/start", page);
  start.searchParams.set("returnTo", path);
  if (account) start.searchParams.set("account", account);
  return start.toString();
}

/** A link to a moved page. Without a known host it points at auth's home, which only links back. */
export function accountPageHref(path: AccountPagePath): string {
  return accountPageUrl(path) ?? "/";
}
