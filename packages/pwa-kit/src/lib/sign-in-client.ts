/**
 * Framework-free sign-in for the phone apps (ADR-0086, #3611): the
 * auth.barrels.gd handoff with PKCE, so the app holds no client secret.
 *
 * 1. `startSignIn` makes a verifier, state and S256 challenge, keeps the verifier
 *    and state in per-tab storage and sends the browser to auth.barrels.gd.
 * 2. Auth returns the browser to the app's registered address with `code` and
 *    `state`. `readCallback` checks `state` against what was stored (once).
 * 3. `redeemCode` swaps the code and the verifier for the app's own session.
 *
 * The verifier never leaves the device except in step 3, to the API. Nothing is
 * logged. The caller owns what happens to the session (ADR-0061 token rules).
 */

/** The part of `Storage` this module uses; `sessionStorage` fits. */
export interface PendingStorage {
  getItem: (key: string) => string | null;
  removeItem: (key: string) => void;
  setItem: (key: string, value: string) => void;
}

export interface SignInChallenge {
  /** Base64url SHA-256 of the verifier (the PKCE S256 `code_challenge`). */
  challenge: string;
  /** Random value that ties the return to this sign-in. */
  state: string;
  /** Random secret the app keeps until redeem (RFC 7636, 43 characters). */
  verifier: string;
}

export interface SignInConfig {
  /** The app's registry key, for example `salesbus`. */
  app: string;
  /** Auth app origin, for example `https://auth.barrels.gd`. */
  authUrl: string;
  /**
   * Ask auth.barrels.gd for a fresh credential even if the browser's account
   * session is live (`prompt=login`, ADR-0086): set after an app sign-out, so the
   * next person on a shared phone cannot continue as the last one.
   */
  freshCredential?: boolean;
  /** One of the app's registered return addresses, exactly. */
  redirectUri: string;
}

export type CallbackResult =
  | { kind: "code"; code: string; state: string; verifier: string }
  /** Not a sign-in return (no `code` and no `error`), or one to ignore (`signedIn`). */
  | { kind: "none" }
  /** Wrong or missing `state`, no sign-in pending, or an error reply. */
  | { kind: "invalid" };

/** Set while a sign-in that came back is being finished in this window. Not a secret. */
export const FINISHING_KEY = "barrels:sign-in:finishing";
/** The sessionStorage key of the attempt in flight. */
export const PENDING_KEY = "barrels:sign-in:pending";
const VERIFIER_BYTES = 32;
const STATE_BYTES = 24;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function randomToken(length: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(length)));
}

/** A fresh verifier, its S256 challenge and a state value (Web Crypto only). */
export async function createChallenge(): Promise<SignInChallenge> {
  const verifier = randomToken(VERIFIER_BYTES);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier)
  );
  return {
    challenge: base64Url(new Uint8Array(digest)),
    state: randomToken(STATE_BYTES),
    verifier,
  };
}

/** The auth.barrels.gd address that starts the handoff. */
export function buildContinueUrl(
  config: SignInConfig,
  challenge: Pick<SignInChallenge, "challenge" | "state">
): string {
  const url = new URL("/continue", config.authUrl);
  url.searchParams.set("app", config.app);
  url.searchParams.set("state", challenge.state);
  url.searchParams.set("code_challenge", challenge.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("redirect_uri", config.redirectUri);
  if (config.freshCredential) {
    url.searchParams.set("prompt", "login");
  }
  return url.toString();
}

/**
 * Begins sign-in: keeps verifier and state, then hands the address to
 * `navigate` (normally `(url) => window.location.assign(url)`).
 */
export async function startSignIn(
  config: SignInConfig,
  storage: PendingStorage,
  navigate: (url: string) => void
): Promise<void> {
  const challenge = await createChallenge();
  storage.setItem(
    PENDING_KEY,
    JSON.stringify({ state: challenge.state, verifier: challenge.verifier })
  );
  navigate(buildContinueUrl(config, challenge));
}

function readPending(
  storage: PendingStorage
): { state: string; verifier: string } | null {
  const raw = storage.getItem(PENDING_KEY);
  // One use: whatever happens next, this sign-in attempt is over.
  storage.removeItem(PENDING_KEY);
  if (!raw) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === "object" &&
      value !== null &&
      "state" in value &&
      "verifier" in value &&
      typeof value.state === "string" &&
      typeof value.verifier === "string"
    ) {
      return { state: value.state, verifier: value.verifier };
    }
  } catch {
    // Treated as no pending sign-in.
  }
  return null;
}

/** The return address without `code`, `state` and the error parameters. */
export function cleanCallbackUrl(location: string): string {
  const url = new URL(location);
  for (const name of ["code", "state", "error", "error_description"]) {
    url.searchParams.delete(name);
  }
  return url.toString();
}

/** Swaps the address in the history for `url` (the browser's `history.replaceState`). */
export type ReplaceUrl = (url: string) => void;

/**
 * Reads the return from auth.barrels.gd. The stored attempt is removed on every
 * call that sees a `code` or an `error`, so a replayed or forged return finds
 * nothing to match.
 *
 * Requirement (ADR-0086): the code is a bearer secret while it lives (60 s), so
 * on every return that carries `code` or `error`, valid or not, `replaceUrl` is
 * called with the cleaned address before this function returns, and so before
 * any request, error report or analytics event can read the address. A caller
 * passes `replaceAddress` (`back-step.ts`): a plain `history.replaceState(null, …)`
 * makes Next.js reload the page at a later Back.
 *
 * `signedIn` says that a session is already stored on this phone. A return this
 * window did not start (no attempt, or another `state`) then reads as `none`: a
 * pasted, used or foreign address neither signs anybody in or out nor shows a
 * message. A return this window did start is never ignored, so on a shared phone
 * the person who just signed in is not left with the last one's session.
 */
export function readCallback(
  location: string,
  storage: PendingStorage,
  replaceUrl: ReplaceUrl,
  signedIn = false
): CallbackResult {
  const params = new URL(location).searchParams;
  const code = params.get("code");
  if (!(params.has("code") || params.has("error"))) {
    return { kind: "none" };
  }
  replaceUrl(cleanCallbackUrl(location));
  const pending = readPending(storage);
  const state = params.get("state");
  if (!(pending && state && state === pending.state)) {
    return { kind: signedIn ? "none" : "invalid" };
  }
  if (!code) {
    return { kind: "invalid" };
  }
  return { code, kind: "code", state, verifier: pending.verifier };
}

/**
 * `readCallback` for an app whose session other windows share. It leaves a mark
 * (`FINISHING_KEY`) before it hands out a code. A window that is reloaded before the
 * app calls `signInFinished` reads as `invalid`: the code is gone, and without this
 * the app would open as the last person and not say so.
 */
export function readSignIn(
  location: string,
  storage: PendingStorage,
  replaceUrl: ReplaceUrl,
  signedIn = false
): CallbackResult {
  const result = readCallback(location, storage, replaceUrl, signedIn);
  try {
    if (result.kind === "code") {
      storage.setItem(FINISHING_KEY, "1");
    } else if (storage.getItem(FINISHING_KEY) !== null) {
      storage.removeItem(FINISHING_KEY);
      return { kind: "invalid" };
    }
  } catch {
    // Without the mark a reload is not noticed; the sign-in itself still works.
  }
  return result;
}

/** The sign-in has an outcome (signed in, refused, or answered "stay"): the mark goes. */
export function signInFinished(storage: PendingStorage | null): void {
  try {
    storage?.removeItem(FINISHING_KEY);
  } catch {
    // Nothing to forget.
  }
}

export class RedeemError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Sign-in could not be completed (${status})`);
    this.name = "RedeemError";
    this.status = status;
  }
}

export interface RedeemInput<T> {
  /** API base including the version, for example `https://api.barrels.gd/api/v1`. */
  apiUrl: string;
  code: string;
  config: SignInConfig;
  fetcher?: typeof fetch;
  /** Checks the reply (for example a Zod schema's `parse`). */
  parse: (json: unknown) => T;
  state: string;
  verifier: string;
}

/**
 * Swaps the code and verifier for the app's session (the same
 * `SessionLoginResponse` the email-code sign-in returns). The code is single
 * use: on any failure the person starts sign-in again.
 */
export async function redeemCode<T>(input: RedeemInput<T>): Promise<T> {
  const { apiUrl, code, config, parse, state, verifier } = input;
  const response = await (input.fetcher ?? fetch)(
    `${apiUrl}/auth/apps/${encodeURIComponent(config.app)}/handoff/redeem`,
    {
      body: JSON.stringify({
        code,
        code_verifier: verifier,
        redirect_uri: config.redirectUri,
        state,
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    }
  );
  if (!response.ok) {
    throw new RedeemError(response.status);
  }
  return parse(await response.json());
}
