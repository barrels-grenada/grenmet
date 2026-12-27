import "server-only";

import type { Route } from "next";
import { getSafeReturnTo } from "./return-to";

/** Any origin does: only a path of this app is ever read against it. */
const LOCAL = "https://local.invalid";
const HANDOFF = "/continue";
/** The screens a hand-off can pass on its way. */
const VIA = new Set(["/agree", "/passkeys/new", "/second-step"]);
/** How many of those screens, one inside the other, an account is read through. */
const READ_SCREENS = 2;
/**
 * One more to write it: a screen that asks who is signing in puts its own address
 * around the one it read, and the answer has to reach the hand-off.
 */
const WRITE_SCREENS = READ_SCREENS + 1;

/** Longer than any real return address; it bounds the work done on one. */
const MAX_LENGTH = 8192;

/**
 * The address as a path of this app; null for another app's. `getSafeReturnTo`
 * has turned a full address of this app, or one with a slash at the end, into
 * the plain path.
 */
function localUrl(address: string | null): URL | null {
  if (!address || address.length > MAX_LENGTH) return null;
  const path = getSafeReturnTo(address);
  return path?.startsWith("/") ? new URL(path, LOCAL) : null;
}

function pathOf(url: URL): Route {
  return `${url.pathname}${url.search}` as Route;
}

/** The hand-off an address leads to, straight or by way of the screens in `VIA`. */
function handoffOf(
  address: string | null,
  screens: number
): { handoff: URL; via: URL[] } | null {
  const via: URL[] = [];
  let url = localUrl(address);
  while (url && VIA.has(url.pathname) && via.length < screens) {
    via.push(url);
    url = localUrl(url.searchParams.get("returnTo"));
  }
  return url?.pathname === HANDOFF ? { handoff: url, via } : null;
}

/**
 * A return address for the account that just signed in or was confirmed. A
 * hand-off (`/continue`) carries the account's id, and /continue opens the app
 * for that account only. Screens on the way there carry it in their own return
 * address, three levels deep. Others, and one that is too long, are unchanged.
 */
export function returnForAccount(
  returnTo: Route | null,
  account: string
): Route | null {
  const found = handoffOf(returnTo, WRITE_SCREENS);
  if (!found) return returnTo;
  found.handoff.searchParams.set("account", account);
  return found.via.reduceRight((next, screen) => {
    screen.searchParams.set("returnTo", next);
    return pathOf(screen);
  }, pathOf(found.handoff));
}

/** The account a return address was made for; null when it names none. */
export function accountOfReturn(returnTo: string | null): string | null {
  return (
    handoffOf(returnTo, READ_SCREENS)?.handoff.searchParams.get("account") ??
    null
  );
}
