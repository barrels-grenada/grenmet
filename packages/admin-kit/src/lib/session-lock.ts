/**
 * The browser side of the lock of a staff app (ADR-0086): questions to the app's own
 * `POST /auth/lock` and the passkey ceremony. The session secret never leaves the
 * HttpOnly cookie.
 */

import { timeoutSignal } from "./timeout-signal";

export const LOCK_PATH = "/auth/lock";

const TIMEOUT_MS = 10_000;
const NO_UNLOCK_YET =
  "This page cannot be unlocked just now. Wait a few minutes, then try again.";
const PADDING = /[=]+$/u;

export type LockAnswer =
  | { kind: "open"; endsInMs: number; locksInMs: number }
  | { kind: "locked"; passkey: boolean; password: boolean }
  /** No session any more: a full sign-in is needed. */
  | { kind: "ended" }
  /** Somebody else is signed in to this app now. */
  | { kind: "other" }
  /** The API has no lock yet: this page can be newer than it during a release. */
  | { kind: "none" }
  | { kind: "refused"; message: string }
  /** No connection, or no answer that can be read. Nothing is known. */
  | { kind: "unknown" };

interface Posted {
  readonly body: Record<string, unknown>;
  readonly status: number;
}

async function post(body: object): Promise<Posted | null> {
  const timeout = timeoutSignal(TIMEOUT_MS);
  try {
    const response = await fetch(LOCK_PATH, {
      body: JSON.stringify(body),
      cache: "no-store",
      headers: { "content-type": "application/json" },
      method: "POST",
      signal: timeout.signal,
    });
    const parsed: unknown = await response.json().catch(() => null);
    return {
      body: (parsed ?? {}) as Record<string, unknown>,
      status: response.status,
    };
  } catch {
    return null;
  } finally {
    timeout.clear();
  }
}

/** Open only with both times: without them the page would never lock again. */
function readOpen(body: Posted["body"]): LockAnswer {
  const { ends_in_seconds: ends, locks_in_seconds: locks, status } = body;
  return status === "open" && Number.isFinite(ends) && Number.isFinite(locks)
    ? {
        endsInMs: Number(ends) * 1000,
        kind: "open",
        locksInMs: Number(locks) * 1000,
      }
    : { kind: "unknown" };
}

function read(posted: Posted | null): LockAnswer {
  if (!posted || posted.status >= 500) return { kind: "unknown" };
  const { body, status } = posted;
  if (status === 401) return { kind: "ended" };
  if (status === 409) return { kind: "other" };
  if (status === 404) return { kind: "refused", message: NO_UNLOCK_YET };
  if (status !== 200) {
    return {
      kind: "refused",
      message:
        typeof body.detail === "string"
          ? body.detail
          : "That did not work. Try again.",
    };
  }
  if (body.status === "locked") {
    return {
      kind: "locked",
      passkey: body.passkey === true,
      password: body.password === true,
    };
  }
  return readOpen(body);
}

/** Where the session stands. `active` counts what the person just did. */
export async function askSession(
  account: string,
  { active = false }: { readonly active?: boolean } = {}
): Promise<LockAnswer> {
  const posted = await post({ account, action: "state", active });
  return posted?.status === 404 ? { kind: "none" } : read(posted);
}

export async function unlockWithPassword(
  account: string,
  password: string
): Promise<LockAnswer> {
  return read(await post({ account, action: "unlock", password }));
}

function toBytes(value: string): Uint8Array<ArrayBuffer> {
  const text = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(text, (character) => character.codePointAt(0) ?? 0);
}

function toText(value: ArrayBuffer): string {
  const text = String.fromCodePoint(...new Uint8Array(value));
  return btoa(text)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(PADDING, "");
}

interface RequestOptions {
  readonly allowCredentials?: readonly { readonly id: string }[];
  readonly challenge: string;
  readonly rpId?: string;
  readonly timeout?: number;
}

const CANCELLED: LockAnswer = {
  kind: "refused",
  message: "The passkey was not used. Try again, or use your password.",
};

/** Asks for the passkey on this page, so nothing typed is lost. */
export async function unlockWithPasskey(account: string): Promise<LockAnswer> {
  const started = await post({ account, action: "options" });
  if (started?.status !== 200) return read(started);
  const options = started.body.options as RequestOptions;
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        allowCredentials: (options.allowCredentials ?? []).map(({ id }) => ({
          id: toBytes(id),
          type: "public-key" as const,
        })),
        challenge: toBytes(options.challenge),
        rpId: options.rpId,
        timeout: options.timeout,
        userVerification: "required",
      },
    })) as PublicKeyCredential | null;
  } catch {
    // Cancelled, timed out, or no passkey on this device: the password is there too.
    return CANCELLED;
  }
  if (!credential) return CANCELLED;
  const given = credential.response as AuthenticatorAssertionResponse;
  return read(
    await post({
      account,
      action: "unlock",
      ceremony_token: started.body.ceremony_token,
      credential: {
        clientExtensionResults: {},
        id: credential.id,
        rawId: toText(credential.rawId),
        response: {
          authenticatorData: toText(given.authenticatorData),
          clientDataJSON: toText(given.clientDataJSON),
          signature: toText(given.signature),
          userHandle: given.userHandle ? toText(given.userHandle) : null,
        },
        type: "public-key",
      },
    })
  );
}

/** Asks the page's `SignInWatch` to look at the sign-in at once. */
export const CHECK_SIGN_IN_EVENT = "barrels:check-sign-in";

/** Sent to the window when the cover comes off: the person can go on. */
export const SIGN_IN_OPEN_EVENT = "barrels:sign-in-open";

/**
 * For a client that was refused with 401. True when the page has a `SignInWatch`: it
 * asks the server and covers the page if it is locked or the sign-in is over, so what
 * was typed stays. False on any other page, where the caller sends the person to sign in.
 */
export function checkSignIn(): boolean {
  if (typeof window === "undefined") return false;
  return !window.dispatchEvent(
    new Event(CHECK_SIGN_IN_EVENT, { cancelable: true })
  );
}
