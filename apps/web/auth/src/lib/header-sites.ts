import { env } from "./env";

/**
 * The static Barrels sites whose top bar asks who is signed in: the homepage,
 * Games and Learn. They keep no session of their own, so this list is short and
 * exact on purpose: a site here can read a visitor's first name and photo.
 * Apps with their own sign-in never belong here (ADR-0017).
 */
const HOME = "barrels";
const STATIC_SITES = ["games", "learn"];
const LIVE_DOMAIN = "barrels.gd";
const AUTH_HOST = /^auth\.(.+)$/u;

/** Their exact origins, beside this deployment's own address (auth.<domain>). */
export function headerSiteOrigins(): string[] {
  if (!URL.canParse(env.AUTH_APP_URL)) return [];
  const own = new URL(env.AUTH_APP_URL);
  const domain = AUTH_HOST.exec(own.hostname)?.[1];
  if (own.protocol !== "https:" || !domain) return [];
  const home =
    domain === LIVE_DOMAIN
      ? [domain, `www.${domain}`]
      : // Staging: barrels.staging.barrels.gd is the homepage.
        [`${HOME}.${domain}`];
  return [...home, ...STATIC_SITES.map((site) => `${site}.${domain}`)].map(
    (host) => `https://${host}`
  );
}

/** Whether a page of this origin may read who is signed in. */
export function isHeaderSite(origin: string | null): origin is string {
  if (!origin) return false;
  if (headerSiteOrigins().includes(origin)) return true;
  // On a developer's machine every app has the same host and its own port.
  return (
    env.NODE_ENV === "development" &&
    URL.canParse(origin) &&
    new URL(origin).hostname === new URL(env.AUTH_APP_URL).hostname
  );
}
