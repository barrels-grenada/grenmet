// Holding a Scan grant link's token between the address bar and the redeem call.
// The token is in the fragment so it never reaches a server log. It is read once,
// removed from the address bar, and kept only in this tab's sessionStorage while
// the person signs in (the sign-in comes back to /organiser, which the registry
// lists exactly). It is held with the time it was stored and forgotten after
// HELD_GRANT_MINUTES (the link itself lives as long), and /organiser
// drops it on sign-out. Never in localStorage, a log, an error report or analytics.

import type { SessionStorageLike } from "@/organiser/session";

/** The one key in this tab's sessionStorage that holds a waiting grant token. */
export const PENDING_GRANT_KEY = "printix-scan.pending-grant";

const FRAGMENT_NAME = "grant";

/** How long a held token is kept; the same as the API's link lifetime (EVENTS_SCAN_GRANT_MINUTES, 15). */
export const HELD_GRANT_MINUTES = 15;
const HELD_GRANT_MS = HELD_GRANT_MINUTES * 60_000;

/** The token in `#grant=<token>`, or null when the fragment has none. */
export function grantFromFragment(hash: string): string | null {
  const params = new URLSearchParams(
    hash.startsWith("#") ? hash.slice(1) : hash
  );
  const token = params.get(FRAGMENT_NAME)?.trim() ?? "";
  return token === "" ? null : token;
}

export function holdGrant(
  storage: SessionStorageLike | null,
  token: string,
  now: number = Date.now()
): void {
  try {
    storage?.setItem(PENDING_GRANT_KEY, JSON.stringify({ token, at: now }));
  } catch {
    // The token is still in memory for this page load; only a sign-in round trip needs storage.
  }
}

/** The held token, or null when none, unreadable or older than the expiry (dropped then). */
export function heldGrant(
  storage: SessionStorageLike | null,
  now: number = Date.now()
): string | null {
  try {
    const raw = storage?.getItem(PENDING_GRANT_KEY) ?? null;
    if (raw === null) {
      return null;
    }
    const held: unknown = JSON.parse(raw);
    if (
      typeof held === "object" &&
      held !== null &&
      "token" in held &&
      "at" in held &&
      typeof held.token === "string" &&
      held.token !== "" &&
      typeof held.at === "number" &&
      now - held.at >= 0 &&
      now - held.at < HELD_GRANT_MS
    ) {
      return held.token;
    }
  } catch {
    // Unreadable storage or a value this code did not write: treat as nothing held.
  }
  dropGrant(storage);
  return null;
}

export function dropGrant(storage: SessionStorageLike | null): void {
  try {
    storage?.removeItem(PENDING_GRANT_KEY);
  } catch {
    // Nothing more to do: the key is only a waiting token.
  }
}

/**
 * Reads the token from the address once and removes the fragment from the
 * address bar, then falls back to the one held across a sign-in.
 */
export function takeGrant(
  storage: SessionStorageLike | null,
  location: Pick<Location, "hash" | "pathname" | "search">,
  replaceAddress: (url: string) => void
): string | null {
  const fromAddress = grantFromFragment(location.hash);
  if (location.hash !== "") {
    replaceAddress(`${location.pathname}${location.search}`);
  }
  if (fromAddress !== null) {
    holdGrant(storage, fromAddress);
    return fromAddress;
  }
  return heldGrant(storage);
}
