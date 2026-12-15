// The volunteer phone's saved ticket list: codes, their signed tokens and whether
// each is admitted. No names, no contact details (a guest search shows a short name
// once and keeps nothing). Kept in localStorage for one job so scanning works with no
// signal after a reload; data for another job is dropped on load, and the whole list is
// cleared when the link ends.

import type { SessionStorageLike } from "@/organiser/session";
import { forgetInvite } from "@/volunteer/invite";

const QUEUE_KEY_PREFIX = "pwa-kit.scans.";

export const LIST_KEY = "printix-volunteer.list";

export interface SavedEntry {
  /** True when the server (or this phone's own sync) says it was admitted. */
  readonly admitted: boolean;
  readonly token: string;
}

export interface SavedList {
  readonly entries: Record<string, SavedEntry>;
  readonly jobId: string;
}

function isEntry(value: unknown): value is SavedEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { admitted, token } = value as Record<string, unknown>;
  return typeof admitted === "boolean" && typeof token === "string";
}

export function loadList(
  storage: SessionStorageLike | null,
  jobId: string
): SavedList {
  const empty: SavedList = { jobId, entries: {} };
  try {
    const raw = storage?.getItem(LIST_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (typeof parsed !== "object" || parsed === null) {
      return empty;
    }
    const { entries, jobId: savedJob } = parsed as Record<string, unknown>;
    if (savedJob !== jobId || typeof entries !== "object" || entries === null) {
      return empty;
    }
    const kept: Record<string, SavedEntry> = {};
    for (const [code, entry] of Object.entries(entries)) {
      if (isEntry(entry)) {
        kept[code] = entry;
      }
    }
    return { jobId, entries: kept };
  } catch {
    return empty;
  }
}

export function saveList(
  storage: SessionStorageLike | null,
  list: SavedList
): void {
  try {
    storage?.setItem(LIST_KEY, JSON.stringify(list));
  } catch {
    // Memory still holds it for this page.
  }
}

export function clearList(storage: SessionStorageLike | null): void {
  try {
    storage?.removeItem(LIST_KEY);
  } catch {
    // Nothing more to do.
  }
}

/**
 * Everything a volunteer phone holds for a link that has ended: the link itself, the
 * saved list and the job's scan queue (the job is named by the saved list). Every 410
 * path and "Forget this link" use this. The device id stays: it is not a secret and a
 * new link on this phone must bind to the same one.
 */
export function wipeVolunteerData(storage: SessionStorageLike | null): void {
  try {
    const raw = storage?.getItem(LIST_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    const jobId =
      typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>).jobId
        : null;
    if (typeof jobId === "string") {
      storage?.removeItem(`${QUEUE_KEY_PREFIX}${jobId}`);
    }
  } catch {
    // An unreadable list names no queue; the list and link are still removed below.
  }
  clearList(storage);
  forgetInvite(storage);
}
