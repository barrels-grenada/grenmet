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
import { noteServerTime } from "@/lib/clock";
import { invalidResponse, isHttpError, sessionEnded } from "@/lib/problems";
import { reportError } from "@/lib/report-error";

/** The only localStorage key for the session token. */
export const SESSION_STORAGE_KEY = "bus.session";

/**
 * Set by Sign out, cleared by the next sign-in (ADR-0086): while it is set the
 * round trip asks auth.barrels.gd for a fresh credential (`prompt=login`), so the
 * next person on a shared phone cannot continue as the last. Not a secret.
 */
export const FRESH_SIGN_IN_KEY = "bus.fresh-sign-in";

/**
 * The signed-in person's opaque server id, kept beside the session token so the
 * app can open without signal on that person's saved runs, times and waiting
 * marks. No name and no email. Gone with the session.
 */
export const OWNER_KEY = "bus.owner";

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

/** Somebody else's session took the place of this window's. */
export interface PersonChange {
  /** Null when the app was opened without signal: the phone knew the id only. */
  readonly before: Person | null;
  readonly beforeId: string;
  readonly person: Person;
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

export class BusSession {
  private readonly origin: string;
  private readonly storage: SessionStorageLike | null;
  private readonly now: () => number;
  private readonly listeners = new Set<(reason: EndReason) => void>();
  private readonly personListeners = new Set<(person: Person) => void>();
  private readonly replaced = new Set<(change: PersonChange) => void>();
  /** Whose work this window shows. Another window cannot change it, only a renewal here. */
  private owner: string | null = null;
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
    this.owner = this.token === null ? null : this.readStoredOwner();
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

  /** Whose session this phone holds, known before the server has answered. */
  ownerId(): string | null {
    return this.token === null ? null : (this.owner ?? this.readStoredOwner());
  }

  /** Called with the person after every sign-in and refresh. */
  onPerson(listener: (person: Person) => void): () => void {
    this.personListeners.add(listener);
    return () => {
      this.personListeners.delete(listener);
    };
  }

  /**
   * Called when a renewal answers for somebody else: they signed in in another
   * window of this phone, and both windows now hold their session.
   */
  onReplaced(listener: (change: PersonChange) => void): () => void {
    this.replaced.add(listener);
    return () => {
      this.replaced.delete(listener);
    };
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
    // The server stamps the session with its own time at every refresh.
    noteServerTime(login.session.last_used_at);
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
    this.owner = login.user.id;
    this.refreshMayBeLost = false;
    try {
      this.storage?.removeItem(FRESH_SIGN_IN_KEY);
      this.storage?.setItem(SESSION_STORAGE_KEY, login.session_token);
      this.storage?.setItem(OWNER_KEY, login.user.id);
      this.persisted = this.storage !== null;
    } catch (error) {
      // The session still works in memory; only a reload would lose it.
      reportError(error, "bus-storage");
    }
    for (const listener of this.personListeners) {
      listener(this.signedIn);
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
      reportError(error, "bus-sign-out");
    } finally {
      this.clear();
      try {
        this.storage?.setItem(FRESH_SIGN_IN_KEY, "1");
      } catch (error) {
        reportError(error, "bus-storage");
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
        reportError(error, "bus-sign-out")
      );
      throw sessionEnded();
    }
    const before = this.signedIn;
    const beforeId = this.owner;
    this.adopt(login);
    const person = this.signedIn;
    if (beforeId !== null && person !== null && person.id !== beforeId) {
      for (const listener of this.replaced) {
        listener({ before, beforeId, person });
      }
    }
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
      reportError(error, "bus-storage");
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
    this.owner = null;
    this.pending = null;
    this.refreshMayBeLost = false;
    this.persisted = false;
    try {
      this.storage?.removeItem(SESSION_STORAGE_KEY);
      this.storage?.removeItem(OWNER_KEY);
    } catch (error) {
      reportError(error, "bus-storage");
    }
  }

  private readStoredOwner(): string | null {
    try {
      return this.storage?.getItem(OWNER_KEY) ?? null;
    } catch {
      return null;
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
  return await locks.request("bus.session.refresh", task);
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
