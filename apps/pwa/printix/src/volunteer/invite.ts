// A volunteer's invite secret and device id (ADR-0076, #4003). The secret comes
// in the fragment so it never reaches a server log; it is read once, removed from
// the address bar, and kept in this origin's localStorage so the phone can sync
// again after a reload (the volunteer has no account to sign in with). The device
// id is random, made once and kept. Neither is ever logged, reported or put in a URL.

import type { SessionStorageLike } from "@/organiser/session";

export const INVITE_KEY = "printix-volunteer.invite";
export const DEVICE_KEY = "printix-volunteer.device";

const FRAGMENT_NAME = "invite";

/** The secret in `#invite=<secret>`, or null when the fragment has none. */
export function inviteFromFragment(hash: string): string | null {
  const params = new URLSearchParams(
    hash.startsWith("#") ? hash.slice(1) : hash
  );
  const secret = params.get(FRAGMENT_NAME)?.trim() ?? "";
  return secret === "" ? null : secret;
}

function read(storage: SessionStorageLike | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(
  storage: SessionStorageLike | null,
  key: string,
  value: string
): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Still in memory for this page load; only a later reload needs storage.
  }
}

export function forgetInvite(storage: SessionStorageLike | null): void {
  try {
    storage?.removeItem(INVITE_KEY);
  } catch {
    // Nothing more to do.
  }
}

/**
 * Reads the secret from the address once, removes the fragment from the address
 * bar at once, then falls back to the one kept from an earlier visit. A new link
 * replaces the old one.
 */
export function takeInvite(
  storage: SessionStorageLike | null,
  location: Pick<Location, "hash" | "pathname" | "search">,
  replaceAddress: (url: string) => void
): string | null {
  const fromAddress = inviteFromFragment(location.hash);
  if (location.hash !== "") {
    replaceAddress(`${location.pathname}${location.search}`);
  }
  if (fromAddress !== null) {
    write(storage, INVITE_KEY, fromAddress);
    return fromAddress;
  }
  return read(storage, INVITE_KEY);
}

function randomId(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The stable device id (48 hex characters; the API wants 16 to 128). Made once. */
export function deviceId(
  storage: SessionStorageLike | null,
  make: () => string = randomId
): string {
  const held = read(storage, DEVICE_KEY);
  if (held !== null && held.length >= 16 && held.length <= 128) {
    return held;
  }
  const fresh = make();
  write(storage, DEVICE_KEY, fresh);
  return fresh;
}
