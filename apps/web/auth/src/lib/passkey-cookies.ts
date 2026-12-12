import "server-only";

import { cookies } from "next/headers";
import { env } from "./env";

/**
 * Passkey cookies, all written by the auth server and never readable by
 * scripts. The ceremony tokens (ADR-0082 decision 4) live five minutes and are
 * cleared after use; the offer marker remembers that the one-time upgrade
 * prompt was shown, for 90 days.
 */
export const PASSKEY_SIGN_IN_COOKIE = "__Host-passkey_sign_in";
export const PASSKEY_REGISTER_COOKIE = "__Host-passkey_register";
export const PASSKEY_OFFER_COOKIE = "passkey_offer";

const CEREMONY_SECONDS = 5 * 60;
const OFFER_SECONDS = 90 * 24 * 60 * 60;

// `__Host-` cookies must be Secure, and every passkey ceremony runs on this site.
const CEREMONY_OPTIONS = {
  httpOnly: true,
  path: "/",
  sameSite: "lax" as const,
  secure: true,
};

export async function setCeremonyToken(
  name: typeof PASSKEY_SIGN_IN_COOKIE | typeof PASSKEY_REGISTER_COOKIE,
  token: string
): Promise<void> {
  const store = await cookies();
  store.set(name, token, { ...CEREMONY_OPTIONS, maxAge: CEREMONY_SECONDS });
}

/** Read the ceremony token and clear it, so it is single-use on this side too. */
export async function takeCeremonyToken(
  name: typeof PASSKEY_SIGN_IN_COOKIE | typeof PASSKEY_REGISTER_COOKIE
): Promise<string | null> {
  const store = await cookies();
  const token = store.get(name)?.value ?? null;
  store.set(name, "", { ...CEREMONY_OPTIONS, maxAge: 0 });
  return token || null;
}

export async function hasPasskeyOffer(): Promise<boolean> {
  const store = await cookies();
  return store.get(PASSKEY_OFFER_COOKIE)?.value === "1";
}

export async function rememberPasskeyOffer(): Promise<void> {
  const store = await cookies();
  store.set(PASSKEY_OFFER_COOKIE, "1", {
    httpOnly: true,
    maxAge: OFFER_SECONDS,
    path: "/",
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
  });
}
