// The person's sign-in state (docs/adr/0061-browser-only-app-sign-in.md), the
// same rules as Salesbus and Shop Keeper (apps/pwa/salesbus/src/lib/session.ts).
//
// - The access token lives in memory only and is renewed before it ends.
// - The session token lives in localStorage under one key (ADR-0086, owner
//   decision 11 Dec 2026: not tab-close), so a reload or a restart of the
//   home-screen app keeps the person signed in. The server ends it at its
//   limits (the everyday rule, or the privileged rule for a privileged
//   person; no cap of its own, #3757), and every refresh replaces it.
// - Each refresh returns a NEW session token that replaces the stored one.
// - Refreshes are serialised: concurrent callers share one request.
// - Nothing else goes in localStorage, and nothing in IndexedDB, a cache or a URL.

import type { SessionLoginResponse } from "@barrelsgd/api-client";
import {
  authLogoutSession,
  authRefreshSession,
  configureApiClient,
  sessionLoginResponseSchema,
} from "@barrelsgd/api-client";
import { invalidResponse, isHttpError, sessionEnded } from "@/lib/problems";
import { reportError } from "@/lib/report-error";

/** The only localStorage key for the session token. */
export const SESSION_STORAGE_KEY = "janitor.session";

/**
 * Set by Sign out, cleared by the next sign-in (ADR-0086): while it is set the
 * round trip asks auth.barrels.gd for a fresh credential (`prompt=login`), so the
 * next person on a shared phone cannot continue as the last. Not a secret.
 */
export const FRESH_SIGN_IN_KEY = "janitor.fresh-sign-in";

/** Renew this long before the access token ends. */
const RENEW_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const LOGOUT_TIMEOUT_MS = 10_000;

/** The part of Web Storage the session needs; tests pass a Map-backed fake. */
export interface SessionStorageLike {
  getItem: (key: string) => string | null;
  removeItem: (key: string) => void;
  setItem: (key: string, value: string) => void;
}

/** This browser's localStorage, or null where it blocks it. */
export function browserLocalStorage(): SessionStorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * This tab's sessionStorage, or null where it blocks it. Holds the sign-in
 * attempt for the round trip, never the session token.
 */
export function browserSessionStorage(): SessionStorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Why the session ended. "dropped": a refresh answer was lost, so the person signs in again. */
export type EndReason = "dropped" | "expired";

/** Who is signed in, as the server said at the last sign-in or refresh. Memory only. */
export interface Person {
  readonly email: string;
  readonly fullName: string;
  /** The opaque server user id; keys the clock-in outbox. Never shown. */
  readonly id: string;
}

interface AccessToken {
  readonly expiresAt: number;
  readonly token: string;
}

/** Validates a sign-in or refresh answer. A response that does not match is a failure. */
export function parseLogin(data: unknown): SessionLoginResponse {
  const parsed = sessionLoginResponseSchema.safeParse(data);
  if (
    !parsed.success ||
    Number.isNaN(Date.parse(parsed.data.access_token_expires_at))
  ) {
    throw invalidResponse();
  }
  return parsed.data;
}

export class JanitorSession {
  private readonly origin: string;
  private readonly storage: SessionStorageLike | null;
  private readonly now: () => number;
  private readonly listeners = new Set<(reason: EndReason) => void>();
  private token: string | null;
  private access: AccessToken | null = null;
  private signedIn: Person | null = null;
  /** True once the session token was written to storage (or read from it). */
  private persisted = false;
  private pending: Promise<void> | null = null;
  /** Set when a refresh answer was lost; cleared on a good answer or sign-out. */
  private refreshMayBeLost = false;
  /** Bumped on sign-out, so a refresh that finishes afterwards is discarded. */
  private epoch = 0;

  constructor(options: {
    readonly origin: string;
    readonly storage: SessionStorageLike | null;
    readonly now?: () => number;
  }) {
    this.origin = options.origin;
    this.storage = options.storage;
    this.now = options.now ?? Date.now;
    this.token = this.readStoredToken();
    this.persisted = this.token !== null;
  }

  /** Whether this tab holds a session token (possibly from before a reload). */
  hasSession(): boolean {
    return this.token !== null;
  }

  /**
   * Follows the token another instance of the app writes (a second tab, or the
   * installed app beside the browser): localStorage is shared, and each refresh
   * replaces the token, so using a stale copy would look like a replay and end
   * the session. A new token is adopted; a removed one means the other instance
   * signed out or was refused, so this one ends too. Returns the stop function.
   */
  watchStorage(target: {
    addEventListener: (
      type: "storage",
      listener: (e: StorageEvent) => void
    ) => void;
    removeEventListener: (
      type: "storage",
      listener: (e: StorageEvent) => void
    ) => void;
  }): () => void {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== SESSION_STORAGE_KEY) {
        return;
      }
      const stored = this.readStoredToken();
      if (stored === this.token) {
        return;
      }
      if (stored === null) {
        this.end(this.epoch);
        return;
      }
      this.token = stored;
    };
    target.addEventListener("storage", onStorage);
    return () => target.removeEventListener("storage", onStorage);
  }

  /** Whether the next sign-in must show a fresh credential (set by Sign out). */
  needsFreshCredential(): boolean {
    try {
      return this.storage?.getItem(FRESH_SIGN_IN_KEY) === "1";
    } catch {
      return false;
    }
  }

  /** The signed-in person, once a sign-in or refresh has answered. */
  person(): Person | null {
    return this.signedIn;
  }

  /** The headers the shared client adds: the access token, if there is one. */
  authorisation(): Record<string, string> {
    return this.access ? { Authorization: `Bearer ${this.access.token}` } : {};
  }

  /** Points the shared API client at this session before a call. */
  prepare(): void {
    configureApiClient({
      baseURL: this.origin,
      getHeaders: () => this.authorisation(),
    });
  }

  /** Called when the server ends the session. */
  onEnded(listener: (reason: EndReason) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Stores a sign-in: the session token in localStorage, the rest in memory. */
  adopt(login: SessionLoginResponse): void {
    this.token = login.session_token;
    this.access = {
      token: login.access_token,
      expiresAt: Date.parse(login.access_token_expires_at),
    };
    this.signedIn = {
      id: login.user.id,
      email: login.user.email,
      fullName: login.user.full_name,
    };
    this.refreshMayBeLost = false;
    try {
      this.storage?.removeItem(FRESH_SIGN_IN_KEY);
      this.storage?.setItem(SESSION_STORAGE_KEY, login.session_token);
      this.persisted = this.storage !== null;
    } catch (error) {
      // The session still works in memory; only a reload would lose it.
      reportError(error, "janitor-storage");
    }
  }

  /**
   * Stores a sign-in this window just finished. Another session, often another
   * person's, may still be on this phone: it is replaced under the refresh lock, so
   * a renewal in another window cannot write it back, and then revoked on the
   * server, which also refuses its access tokens from then on.
   */
  async takeOver(login: SessionLoginResponse): Promise<void> {
    const before = await withRefreshLock(() => {
      const stored = this.readStoredToken();
      // A call of the last person still under way must not try again as this one.
      this.epoch += 1;
      this.adopt(login);
      return Promise.resolve(stored);
    });
    if (before === null || before === login.session_token) {
      return;
    }
    this.prepare();
    try {
      await requestLogout(before);
    } catch (error) {
      // As on sign-out: the phone no longer holds it, whatever the server said.
      reportError(error, "janitor-sign-out");
    }
  }

  /** Ends a sign-in on the server that this phone will not keep. */
  async discard(login: SessionLoginResponse): Promise<void> {
    this.prepare();
    try {
      await requestLogout(login.session_token);
    } catch (error) {
      reportError(error, "janitor-sign-out");
    }
  }

  /**
   * Makes sure the access token is fresh: after a reload this is the refresh that
   * turns the stored session token into a signed-in person. Throws when it fails.
   */
  async ensureFresh(): Promise<void> {
    this.prepare();
    await this.renewIfNeeded();
  }

  /**
   * Runs one call. Renews the access token first when it is near its end. On a
   * 401 it refreshes once and retries once; a second 401 ends the session.
   */
  async call<T>(run: () => Promise<T>): Promise<T> {
    this.prepare();
    await this.renewIfNeeded();
    // The call belongs to the person signed in now; a retry must not run for
    // whoever signs in while it is pending.
    const epoch = this.epoch;
    const used = this.access?.token ?? null;
    try {
      return await run();
    } catch (error) {
      if (!isUnauthorised(error)) {
        throw error;
      }
      await this.refresh(used);
      if (epoch !== this.epoch) {
        throw sessionEnded();
      }
      this.prepare();
      try {
        return await run();
      } catch (retryError) {
        if (isUnauthorised(retryError)) {
          this.end(epoch);
          throw sessionEnded();
        }
        throw retryError;
      }
    }
  }

  /** Signs out: revokes the session on the server, then clears this tab even if that fails. */
  async signOut(): Promise<void> {
    this.prepare();
    const token = this.token;
    this.epoch += 1;
    try {
      if (token !== null) {
        await requestLogout(token);
      }
    } catch (error) {
      reportError(error, "janitor-sign-out");
    } finally {
      this.clear();
      try {
        this.storage?.setItem(FRESH_SIGN_IN_KEY, "1");
      } catch (error) {
        reportError(error, "janitor-storage");
      }
    }
  }

  private async renewIfNeeded(): Promise<void> {
    if (this.access && this.access.expiresAt - this.now() > RENEW_MARGIN_MS) {
      return;
    }
    await this.refresh(this.access?.token ?? null);
  }

  /**
   * Renews the session. `stale` is the access token the caller used. When a newer
   * one is already in place, no second refresh runs.
   */
  refresh(stale: string | null): Promise<void> {
    if (this.pending) {
      return this.pending;
    }
    if (stale !== null && this.access && this.access.token !== stale) {
      return Promise.resolve();
    }
    const run: Promise<void> = this.renew().finally(() => {
      if (this.pending === run) {
        this.pending = null;
      }
    });
    this.pending = run;
    return run;
  }

  private async renew(): Promise<void> {
    this.prepare();
    // One refresh at a time across every instance on this phone (Web Locks),
    // and the newest stored token each time, never a copy another instance has
    // already replaced.
    await withRefreshLock(() => this.renewWithLatestToken());
  }

  private async renewWithLatestToken(): Promise<void> {
    const epoch = this.epoch;
    const stored = this.readStoredToken();
    if (stored !== null) {
      this.token = stored;
    } else if (this.persisted) {
      // The stored token was removed: another instance signed out (or was
      // refused). Do not bring a signed-out session back from memory.
      this.end(epoch);
      throw sessionEnded();
    }
    const sessionToken = this.token;
    if (sessionToken === null) {
      throw sessionEnded();
    }
    let login: SessionLoginResponse;
    try {
      login = await requestRefresh(sessionToken);
    } catch (error) {
      if (isRefusedSession(error)) {
        this.end(epoch);
        throw sessionEnded();
      }
      // The answer may have been lost after the server revoked the old token.
      if (isLostAnswer(error)) {
        this.refreshMayBeLost = true;
      }
      throw error;
    }
    if (epoch !== this.epoch) {
      // Signed out while this request was in flight: revoke what it issued.
      void requestLogout(login.session_token).catch((error: unknown) =>
        reportError(error, "janitor-sign-out")
      );
      throw sessionEnded();
    }
    this.adopt(login);
  }

  /** The server refused the session: clear this tab and tell the screen. */
  private end(epoch: number): void {
    if (epoch !== this.epoch) {
      return;
    }
    const hadSession = this.token !== null;
    const reason: EndReason = this.refreshMayBeLost ? "dropped" : "expired";
    this.clear();
    // The server ended it (idle, day cap, or a lost refresh answer): the next person on a
    // shared phone must not get a one-tap "Continue as <previous person>" (#3630).
    try {
      this.storage?.setItem(FRESH_SIGN_IN_KEY, "1");
    } catch (error) {
      reportError(error, "janitor-storage");
    }
    if (hadSession) {
      for (const listener of this.listeners) {
        listener(reason);
      }
    }
  }

  private clear(): void {
    this.epoch += 1;
    this.token = null;
    this.access = null;
    this.signedIn = null;
    this.pending = null;
    this.refreshMayBeLost = false;
    this.persisted = false;
    try {
      this.storage?.removeItem(SESSION_STORAGE_KEY);
    } catch (error) {
      reportError(error, "janitor-storage");
    }
  }

  private readStoredToken(): string | null {
    try {
      return this.storage?.getItem(SESSION_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  }
}

/** Runs `task` under a cross-instance lock where the browser has Web Locks. */
async function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  const locks =
    typeof navigator === "undefined"
      ? undefined
      : (navigator as { locks?: LockManager }).locks;
  if (!locks) {
    return await task();
  }
  return await locks.request("janitor.session.refresh", task);
}

/** No answer, or a request the phone gave up on: the server may have acted anyway. */
function isLostAnswer(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true;
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

function isUnauthorised(error: unknown): boolean {
  return isHttpError(error) && error.status === 401;
}

/** The server no longer knows this session (or the token is unusable). */
function isRefusedSession(error: unknown): boolean {
  return isHttpError(error) && (error.status === 401 || error.status === 422);
}

async function requestRefresh(
  sessionToken: string
): Promise<SessionLoginResponse> {
  const { data } = await authRefreshSession({
    body: { session_token: sessionToken },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return parseLogin(data);
}

async function requestLogout(sessionToken: string): Promise<void> {
  await authLogoutSession({
    body: { session_token: sessionToken },
    signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS),
  });
}
