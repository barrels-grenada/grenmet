// An area label opened with the phone's own camera lands on `/a/<token>` (Pages
// serves the 404 page, which sends the tab to `/`). The token waits in this tab's
// sessionStorage, through sign-in if needed, until Today takes it and starts the
// visit. It is read once and removed, and ignored after five minutes (a label
// opened on a shared phone must not start the next person's visit later); it
// never goes in the URL or localStorage. Sign-out drops it.

import { labelToken } from "@/lib/label";

const KEY = "janitor.label";
/** A waiting label older than this is not used. */
export const PENDING_LABEL_MAX_AGE_MS = 5 * 60 * 1000;

function tabStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Remembers the label in an address such as `/a/<token>`; false when it is not one. */
export function keepLabelFromPath(path: string, now = new Date()): boolean {
  const token = path.startsWith("/a/") ? labelToken(path) : null;
  const storage = tabStorage();
  if (token === null || storage === null) {
    return false;
  }
  try {
    storage.setItem(KEY, JSON.stringify({ token, at: now.toISOString() }));
    return true;
  } catch {
    return false;
  }
}

/** The waiting label, removed as it is read; null when it is older than five minutes. */
export function takePendingLabel(now = new Date()): string | null {
  const storage = tabStorage();
  try {
    const raw = storage?.getItem(KEY) ?? null;
    storage?.removeItem(KEY);
    if (raw === null) {
      return null;
    }
    const kept: unknown = JSON.parse(raw);
    if (
      typeof kept !== "object" ||
      kept === null ||
      !("token" in kept && "at" in kept) ||
      typeof kept.token !== "string" ||
      typeof kept.at !== "string"
    ) {
      return null;
    }
    const age = now.getTime() - new Date(kept.at).getTime();
    return age >= 0 && age <= PENDING_LABEL_MAX_AGE_MS ? kept.token : null;
  } catch {
    return null;
  }
}

/** Forgets a waiting label (sign-out). */
export function dropPendingLabel(): void {
  try {
    tabStorage()?.removeItem(KEY);
  } catch {
    // Nothing to forget.
  }
}
