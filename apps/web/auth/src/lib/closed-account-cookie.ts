import "server-only";

import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { env } from "./env";
import { hostCookieDeletion, hostCookieName } from "./host-cookie";

/**
 * What the API gave for a right code: good once, for ten minutes, to restore or wipe
 * one closed account. It stays in a cookie that no script can read, so it is never in
 * the page, its address or its history.
 */
const PROOF_COOKIE = "closed_account_proof";
const PROOF_SECONDS = 10 * 60;

/** Which account the proof is for, without writing the address into the cookie. */
function ownerMark(email: string): string {
  return createHash("sha256").update(email).digest("hex");
}

export async function rememberProof(
  email: string,
  proof: string
): Promise<void> {
  const store = await cookies();
  store.set(hostCookieName(PROOF_COOKIE), `${ownerMark(email)}.${proof}`, {
    httpOnly: true,
    maxAge: PROOF_SECONDS,
    path: "/",
    sameSite: "strict",
    secure: env.NODE_ENV === "production",
  });
}

/**
 * The proof for this account, or null. Another tab may have proved another account
 * since: its proof must never restore or delete the one that this page names.
 */
export async function readProof(email: string): Promise<string | null> {
  const store = await cookies();
  const value = store.get(hostCookieName(PROOF_COOKIE))?.value ?? "";
  const mark = `${ownerMark(email)}.`;
  return value.startsWith(mark) ? value.slice(mark.length) || null : null;
}

export async function forgetProof(): Promise<void> {
  const store = await cookies();
  store.delete(hostCookieDeletion(PROOF_COOKIE));
}
