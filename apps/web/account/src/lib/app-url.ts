/** Hosts that are never a deployed origin. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

/**
 * In production the app's own URL must be a real https origin: the localhost
 * default would silently break "Add a passkey" (#3312). Development and test
 * accept any URL, and so does the production build step (no runtime env yet).
 */
export function isAcceptableAppUrl(
  value: string,
  nodeEnv: string | undefined,
  phase: string | undefined
): boolean {
  if (nodeEnv !== "production" || phase === "phase-production-build") {
    return true;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !LOCAL_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}
