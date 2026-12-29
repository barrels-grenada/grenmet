import type { NavUserSignOut } from "../components/nav-user";

// Not in a "use client" file: the shell calls these on the server.

export function toList(
  signOut: NavUserSignOut | readonly NavUserSignOut[]
): readonly NavUserSignOut[] {
  return Array.isArray(signOut)
    ? (signOut as readonly NavUserSignOut[])
    : [signOut as NavUserSignOut];
}

/**
 * The same choice, naming the account that the page shows. Another account can be signed
 * in by the time it is pressed, and the app then ends nothing.
 */
export function signOutOf(
  account: string,
  option: NavUserSignOut
): NavUserSignOut {
  return { ...option, fields: { account, ...option.fields } };
}
