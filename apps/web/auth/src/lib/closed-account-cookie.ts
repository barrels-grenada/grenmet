import "server-only";

import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { env } from "./env";
import { hostCookieDeletion, hostCookieName } from "./host-cookie";

/**
 * What the API gave for a right code: good for ten minutes to download data, restore or wipe
 * one closed account. Only restore or wipe spends it. It stays in a cookie that no script can read, so it is never in
 * the page, its address or its history.
 */
const PROOF_COOKIE = "closed_account_proof";
const PROOF_SECONDS = 10 * 60;

/** The closing a page is about: whose account, and its own moment of wiping. */
export interface ClosingShown {
  email: string;
  restorableUntil: string;
}

/** Which closing the proof is for, without writing the address into the cookie. */
function closingMark({ email, restorableUntil }: ClosingShown): string {
  return createHash("sha256")
    .update(JSON.stringify([email, restorableUntil]))
    .digest("hex");
}

export async function rememberProof(
  closing: ClosingShown,
  proof: string
): Promise<void> {
  const store = await cookies();
  store.set(hostCookieName(PROOF_COOKIE), `${closingMark(closing)}.${proof}`, {
    httpOnly: true,
    maxAge: PROOF_SECONDS,
    path: "/",
    sameSite: "strict",
    secure: env.NODE_ENV === "production",
  });
}

/**
 * The proof for this closing, or null. Another tab may have proved another account
 * since, or a later closing of the same one: that proof must never restore or delete
 * what this page does not show.
 */
export async function readProof(closing: ClosingShown): Promise<string | null> {
  const store = await cookies();
  const value = store.get(hostCookieName(PROOF_COOKIE))?.value ?? "";
  const mark = `${closingMark(closing)}.`;
  return value.startsWith(mark) ? value.slice(mark.length) || null : null;
}

export async function forgetProof(): Promise<void> {
  const store = await cookies();
  store.delete(hostCookieDeletion(PROOF_COOKIE));
}
