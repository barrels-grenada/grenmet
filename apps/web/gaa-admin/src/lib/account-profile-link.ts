/**
 * The person's profile in the account app, on the sibling host of this portal
 * (`gms.barrels.gd` -> `account.barrels.gd`), as `admin-console-link.ts` does for
 * the admin console. In development it is the account app's port on the same
 * machine. Undefined on any other host.
 */
const PORTAL_HOST = /^gms\.((?:staging\.)?barrels\.gd)$/iu;
const ACCOUNT_DEV_PORT = 3018;

export function accountProfileHref(
  host: string | null | undefined,
  development: boolean
): string | undefined {
  const value = host?.trim() ?? "";
  const match = PORTAL_HOST.exec(value);
  if (match) return `https://account.${match[1]?.toLowerCase()}/profile`;
  if (!(development && value)) return undefined;
  const { hostname } = new URL(`http://${value}`);
  return `http://${hostname}:${ACCOUNT_DEV_PORT}/profile`;
}
