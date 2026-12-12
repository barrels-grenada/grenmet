/**
 * The aviation journey issues and cancels real warnings (a transmission row and
 * an outbox row each), so it may only run against staging or a local stack.
 */
const STAGING_SUFFIX = ".staging.barrels.gd";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isStagingOrLocalOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  if (LOCAL_HOSTS.has(host) || host.endsWith(".localhost")) return true;
  return host.endsWith(STAGING_SUFFIX) && host.length > STAGING_SUFFIX.length;
}
