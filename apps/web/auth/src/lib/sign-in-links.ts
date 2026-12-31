import type { Route } from "next";

/**
 * A path on this app that keeps what the person came in with: the return
 * address (validated upstream by getSafeReturnTo), the requested app's name for
 * the heading, and the sign-in method. Empty values are left out of the URL.
 */
export function signInPath(
  path: string,
  options: {
    /** The account this step is for: `/` asks when another one is signed in. */
    account?: string;
    app?: string | null;
    /** Ask "Continue as <name>" when somebody is already signed in. */
    ask?: boolean;
    method?: "password" | "code";
    /** A reauthentication step: the session exists but was made without the authenticator. */
    reauth?: boolean;
    returnTo?: string | null;
  } = {}
): Route {
  const query = new URLSearchParams();
  if (options.account) query.set("account", options.account);
  if (options.app) query.set("app", options.app);
  if (options.method) query.set("method", options.method);
  if (options.ask) query.set("ask", "1");
  if (options.reauth) query.set("reauth", "1");
  if (options.returnTo) query.set("returnTo", options.returnTo);
  const text = query.toString();
  // Typed routes cannot see the query string, so the cast is the same one the
  // admin sign-in uses for its hand-off links.
  return (text ? `${path}?${text}` : path) as Route;
}

/** The browser could not be signed out: the page says so and offers it again. */
export const SIGN_OUT_NOT_ENDED_PATH = "/signed-out?done=not-ended" as Route;

/** The same for "Sign out everywhere", so that trying again asks for the same. */
export function signOutEverywhereNotEndedPath(account: string): Route {
  const query = new URLSearchParams({ account, try: "all" });
  return `${SIGN_OUT_NOT_ENDED_PATH}&${query}` as Route;
}

/** "Sign in" links: a person who follows one is asked who it is when a session exists. */
export const SIGN_IN_HREF = signInPath("/", { ask: true });
