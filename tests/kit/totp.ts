import { createHash, createHmac } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Authenticator codes for the browser journeys. The server refuses a code from a
 * 30-second step it already accepted (replay protection, #2917), so every
 * sign-in claims its step first (`claimTotp`) and no two ever share one.
 * This file imports nothing from the kit or Playwright, so node can test it.
 */

const TOTP_STEP_SECONDS = 30;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const FRESH_MARGIN_MS = 3000;
// Every sign-in of a run needs its own step, so N sign-ins take N steps in
// turn however many workers there are. A staging run signs in about ten times
// (5 minutes); 16 steps (8 minutes) leaves room and fits the 25-minute job.
const MAX_WAITS = 16;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** RFC 6238: SHA-1, 30 second steps, 6 digits. The secret is base32. */
export function totpCode(base32Secret: string, nowMs = Date.now()): string {
  const clean = base32Secret.replace(/[\s=-]/gu, "").toUpperCase();
  let bits = "";
  for (const char of clean) {
    const value = BASE32.indexOf(char);
    if (value < 0) {
      throw new Error("The authenticator secret is not base32.");
    }
    bits += value.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(
    BigInt(Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS))
  );
  const digest = createHmac("sha1", Buffer.from(bytes))
    .update(counter)
    .digest();
  const offset = (digest.at(-1) ?? 0) % 16;
  const binary = digest.readUInt32BE(offset) % 2 ** 31;
  return String(binary % 1_000_000).padStart(6, "0");
}

/** The folder whose files record which steps of one secret are spent. */
export function claimFolder(secret: string, root = tmpdir()): string {
  return join(
    root,
    "grenmet-staging-totp",
    createHash("sha256").update(secret).digest("hex").slice(0, 12)
  );
}

export interface ClaimOptions {
  /** Most steps to wait for a free one before failing; default 3 (90 seconds). */
  maxWaits?: number;
  /** The clock, for tests. */
  now?: () => number;
  /** Called with the milliseconds about to be waited, so a test can extend its timeout. */
  onWait?: (ms: number) => void;
  /** Where the claim files go; defaults to the system temp folder. */
  root?: string;
  /** The wait, for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * A code from a 30-second step no other sign-in of this run has used. Each
 * sign-in claims its step with a file only one process can create, so parallel
 * workers and repeated sign-ins never present the same code twice.
 */
export async function claimTotp(
  secret: string,
  options: ClaimOptions = {}
): Promise<string> {
  const {
    onWait = () => undefined,
    root,
    now = Date.now,
    sleep: wait = sleep,
    maxWaits = MAX_WAITS,
  } = options;
  let waits = 0;
  const folder = claimFolder(secret, root);
  await mkdir(folder, { recursive: true });
  while (true) {
    const nowMs = now();
    const step = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
    const left = (step + 1) * TOTP_STEP_SECONDS * 1000 - nowMs;
    if (left > FRESH_MARGIN_MS) {
      try {
        await writeFile(join(folder, String(step)), "", { flag: "wx" });
        return totpCode(secret, nowMs);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
    }
    waits += 1;
    if (waits > maxWaits) {
      throw new Error(
        `No free authenticator step after waiting for ${maxWaits} steps; too many sign-ins share this secret.`
      );
    }
    onWait(left + 500);
    await wait(left + 500);
  }
}

/** A fresh code: if the current one ends within 3 seconds, wait for the next. */
export async function freshTotp(secret: string): Promise<string> {
  const left =
    TOTP_STEP_SECONDS - (Math.floor(Date.now() / 1000) % TOTP_STEP_SECONDS);
  if (left <= 3) {
    await sleep((left + 1) * 1000);
  }
  return totpCode(secret);
}
