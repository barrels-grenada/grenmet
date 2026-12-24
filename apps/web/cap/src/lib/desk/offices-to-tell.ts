import type {
  CapDisseminationEntryPublic,
  CapOfficeToTell,
} from "@barrelsgd/api-client";

export interface OfficeStatus extends CapOfficeToTell {
  /** When the newest entry for this office says it was told. Null: no entry. */
  toldAt: string | null;
}

/** How the API compares names: case and spacing do not make another office. */
function key(name: string): string {
  return name.trim().replace(/\s+/gu, " ").toLowerCase();
}

/**
 * Which offices on the Met Office's list have an entry in this warning's log.
 * An entry counts only under the office's own name, so a name typed another
 * way leaves the office open: the desk may ask once too often, never too little.
 */
export function officeStatuses(
  offices: readonly CapOfficeToTell[],
  entries: readonly CapDisseminationEntryPublic[]
): OfficeStatus[] {
  const told = new Map<string, string>();
  for (const { disseminated_at, recipient } of entries) {
    if (!recipient) continue;
    const name = key(recipient);
    const known = told.get(name);
    if (!known || Date.parse(disseminated_at) > Date.parse(known)) {
      told.set(name, disseminated_at);
    }
  }
  return offices.map((office) => ({
    ...office,
    toldAt: told.get(key(office.name)) ?? null,
  }));
}
