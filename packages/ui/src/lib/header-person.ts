// Who is signed in, for the top bar of a static Barrels site (ADR-0087). Such a
// site has no session, so its page asks the sign-in site, which answers only the
// sites it lists (`apps/web/auth/src/lib/header-sites.ts`) and only with a first
// name, initials and whether there is a photo. It imports nothing, so the static
// barrels.gd build can copy it to the browser.

export interface HeaderPerson {
  /** Empty for an account without a name: show a plain person icon. */
  readonly initials: string;
  readonly name: string;
  readonly photoUrl: string | null;
}

/** Remembers only that somebody was signed in here, never who. */
const HINT = "barrels-signed-in";
const TIMEOUT_MS = 6000;

/** Whether the last answer was a person: the bar then keeps a round place free. */
export function wasSignedIn(): boolean {
  try {
    return localStorage.getItem(HINT) === "1";
  } catch {
    return false;
  }
}

function remember(signedIn: boolean): void {
  try {
    if (signedIn) localStorage.setItem(HINT, "1");
    else localStorage.removeItem(HINT);
  } catch {
    // Storage is off: the bar may move once while it loads.
  }
}

/** Null when nobody is signed in, and also when the answer does not come. */
export async function readHeaderPerson(
  authOrigin: string
): Promise<HeaderPerson | null> {
  try {
    const response = await fetch(`${authOrigin}/who`, {
      cache: "no-store",
      credentials: "include",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const { person } = await response.json();
    const known =
      typeof person?.name === "string" && typeof person.initials === "string";
    remember(known);
    return known
      ? {
          initials: person.initials,
          name: person.name,
          photoUrl: person.photo === true ? `${authOrigin}/who/photo` : null,
        }
      : null;
  } catch {
    return null;
  }
}

/** Where Sign out goes: the sign-in site asks first, then signs out of this device. */
export function signOutPage(authOrigin: string, returnTo: string): string {
  return `${authOrigin}/sign-out?${new URLSearchParams({ returnTo })}`;
}
