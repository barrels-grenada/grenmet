export interface CatalogPermission {
  description?: string;
  key?: string | null;
}

export interface PermissionGroup {
  /** Prefix before the first dot, e.g. `cap`. */
  domain: string;
  /** Human label derived from the prefix. */
  label: string;
  permissions: (CatalogPermission & { key: string })[];
}

// A Map, not an object literal: a prefix such as `constructor` must not
// resolve to a built-in property.
const DOMAIN_LABELS = new Map<string, string>([
  ["aviationmet", "Aviation meteorology"],
  ["cap", "CAP warnings"],
  ["eregister", "eRegister"],
  ["hr", "HR"],
  ["opslog", "Operations log"],
  ["wxproducts", "Weather products"],
  ["wxwatch", "Weather watch"],
]);

export function domainLabel(domain: string): string {
  const known = DOMAIN_LABELS.get(domain);
  if (known) {
    return known;
  }
  const spaced = domain.replaceAll(/[_-]+/gu, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Groups the permission catalogue by key prefix (the part before the first
 * dot), then orders each group by action. Every key appears exactly once;
 * a repeated key keeps its first entry.
 */
export function groupPermissions(
  catalog: readonly CatalogPermission[]
): PermissionGroup[] {
  const seen = new Set<string>();
  const byDomain = new Map<string, PermissionGroup>();
  for (const permission of catalog) {
    const key = permission.key;
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const dot = key.indexOf(".");
    const domain = dot === -1 ? key : key.slice(0, dot);
    let group = byDomain.get(domain);
    if (!group) {
      group = { domain, label: domainLabel(domain), permissions: [] };
      byDomain.set(domain, group);
    }
    group.permissions.push({ ...permission, key });
  }
  const groups = [...byDomain.values()];
  for (const group of groups) {
    group.permissions.sort((a, b) => a.key.localeCompare(b.key));
  }
  return groups.sort((a, b) => a.label.localeCompare(b.label));
}
