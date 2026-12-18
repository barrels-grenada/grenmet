/**
 * Where the GMS portal sends people for roles, people and access reviews: the
 * Barrels admin console (ADR-0070, #2274). The console sits on the sibling host of
 * this portal (`gms.barrels.gd` -> `admin.barrels.gd`, `gms.staging.barrels.gd` ->
 * `admin.staging.barrels.gd`). Returns undefined on any other host (local
 * development), so the notice shows without a link.
 */
const PORTAL_HOST = /^gms\.((?:staging\.)?barrels\.gd)$/iu;

export function adminConsoleHref(
  host: string | null | undefined,
  path: string
): string | undefined {
  const match = PORTAL_HOST.exec(host?.trim() ?? "");
  if (!match) {
    return undefined;
  }
  return `https://admin.${match[1]?.toLowerCase()}${path}`;
}
