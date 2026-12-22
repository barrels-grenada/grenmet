// Names of the session cookie (#4265). No server-only import: proxies use it.
import { isProductionRuntime } from "./env";

/**
 * The bare cookie name is still read until this moment, so nobody is signed out
 * by the rename. A session lasts at most 30 days from sign-in
 * (SESSION_EXPIRE_DAYS), so this covers a release up to 1 January 2027. Remove
 * the fallback, and this date, after it has passed.
 */
export const BARE_COOKIE_READ_UNTIL = Date.UTC(2027, 0, 31);

/**
 * `__Host-<name>` in a deployed app: the browser accepts it only from this exact
 * host, with Secure, Path=/ and no Domain. Development is plain http and keeps
 * the bare name.
 */
export function hostCookieName(name: string): string {
  return isProductionRuntime() ? `__Host-${name}` : name;
}

/**
 * The session token in a request's cookies. The `__Host-` cookie always wins;
 * the bare name counts only when there is none, and only for a while.
 */
export function sessionTokenFrom(
  cookies: { get: (name: string) => { value: string } | undefined },
  name: string
): string | undefined {
  const current = cookies.get(hostCookieName(name));
  if (current) return current.value || undefined;
  if (Date.now() >= BARE_COOKIE_READ_UNTIL) return;
  return cookies.get(name)?.value || undefined;
}
