import { env } from "./env";

/**
 * A cookie that only this exact host can set (`__Host-`): a takeover of a sibling
 * `barrels.gd` subdomain cannot plant it (#3133). The browser refuses the prefix
 * without Secure, Path=/ and no Domain, so it is used in production only; local
 * development is plain http and keeps the bare name (as the passkey ceremony does).
 */
export function hostCookieName(name: string): string {
  return env.NODE_ENV === "production" ? `__Host-${name}` : name;
}

/** Options that delete a host cookie: they must match how it was set. */
export function hostCookieDeletion(name: string) {
  return {
    name: hostCookieName(name),
    path: "/",
    secure: env.NODE_ENV === "production",
  };
}
