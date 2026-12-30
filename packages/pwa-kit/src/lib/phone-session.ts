// The person's sign-in state in a phone app (docs/adr/0061-browser-only-app-sign-in.md;
// which apps use this class: docs/web/phone-sign-in-session.md).
//
// - The access token lives in memory only and is renewed before it ends.
// - The session token lives in localStorage under one key (ADR-0086, owner
//   decision 11 Dec 2026: 30 days, 14 idle, not tab-close), so a reload or a
//   restart of the home-screen app keeps the person signed in. The server ends
//   it at either limit, and every refresh replaces it.
// - Each refresh returns a NEW session token that replaces the stored one.
// - Refreshes are serialised: concurrent callers share one request.
// - This class puts nothing else in localStorage (typed work is lib/draft.ts), and nothing in IndexedDB, a cache or a URL.

import { isHttpError, sessionEnded } from "./call-errors";
import { reportError } from "./report-error";

/** What the session reads of a sign-in or refresh answer. */
export interface LoginAnswer {
  readonly access_token: string;
  readonly access_token_expires_at: string;
  readonly session_token: string;
  readonly user: { readonly email: string; readonly id: string };
}

/** What the API's sign-out takes. */
export interface LogoutBody {
  readonly session_token: string;
  /** Ends every app the person opened in this browser, not this one alone. */
  readonly this_device?: true;
}

/**
 * The app's own API client: the kit has none. Both calls must pass `signal` on and
 * throw the client's error for a refusal (`isHttpError`).
 */
export interface SessionApi<Login extends LoginAnswer = LoginAnswer> {
  /** Points the client at the API with these headers on every call. */
  readonly connect: (headers: () => Record<string, string>) => void;
  /** `body` as it is: `this_device` is there only for a person's own Sign out. */
  readonly logout: (body: LogoutBody, signal: AbortSignal) => Promise<unknown>;
  /** The answer, checked against the schema. */
  readonly refresh: (
    sessionToken: string,
    signal: AbortSignal
  ) => Promise<Login>;
}

/**
 * The names one app keeps in localStorage. Changing them signs everybody out.
 */
export function sessionKeys(app: string) {
  return {
    /** The business the person chose on this phone. An id, never a secret. */
    business: `${app}.business`,
    /**
     * Set by Sign out, cleared by the next sign-in (ADR-0086): while it is set the
     * round trip asks the sign-in site for a fresh credential (`prompt=login`), so
     * the next person on a shared phone cannot continue as the last. Not a secret.
     */
    fresh: `${app}.fresh-sign-in`,
    /** The only key for the session token. */
    session: `${app}.session`,
  } as const;
}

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
 * Why the session ended here. "dropped": a refresh answer was lost, so the person
 * signs in again. "replaced": somebody else signed in in another window.
 */
export type EndReason = "dropped" | "expired" | "replaced";

/** `by` is the email of the person who signed in, for "replaced". */
export type EndListener = (reason: EndReason, by?: string) => void;

/** Who is signed in, for the screens that name them. */
export interface SignedIn {
  readonly email: string;
  readonly id: string;
}

/**
 * What a sign-out did. "somebody-else": the person it named is not the one signed in.
 * "not-checked": no answer to who that is. "ended": their session was over already.
 * Only "signed-out" ended a session.
 */
export type SignOutResult =
  | "ended"
  | "not-checked"
  | "signed-out"
  | "somebody-else";

interface AccessToken {
  readonly expiresAt: number;
  readonly token: string;
}

export class PhoneSession<Login extends LoginAnswer = LoginAnswer> {
  private readonly api: SessionApi<Login>;
  private readonly app: string;
  private readonly keys: ReturnType<typeof sessionKeys>;
  private readonly storage: SessionStorageLike | null;
  private readonly now: () => number;
  private readonly listeners = new Set<EndListener>();
  private token: string | null;
  private access: AccessToken | null = null;
  private email: string | null = null;
  private user: string | null = null;
  /** True once the session token was written to storage (or read from it). */
  private persisted = false;
  private pending: Promise<void> | null = null;
  /** Set when a refresh answer was lost; cleared on a good answer or sign-out. */
  private refreshMayBeLost = false;
  /** Bumped on sign-out, so a refresh that finishes afterwards is discarded. */
  private epoch = 0;
  /** The stored token when this window last knew whose session it is. */
  private known: string | null;
  /**
   * True once this window's session is over. Whatever its screens still do then
   * fails, also when somebody else's token is stored later: only a sign-in that
   * finishes here opens it again.
   */
  private over = false;

  constructor(options: {
    readonly api: SessionApi<Login>;
    /** The app's registry key: names its storage, its lock and its error reports. */
    readonly app: string;
    readonly storage: SessionStorageLike | null;
    readonly now?: () => number;
  }) {
    this.api = options.api;
    this.app = options.app;
    this.keys = sessionKeys(options.app);
    this.storage = options.storage;
    this.now = options.now ?? Date.now;
    this.token = this.readStoredToken();
    this.known = this.token;
    this.persisted = this.token !== null;
  }

  /** Whether this tab holds a session token (possibly from before a reload). */
  hasSession(): boolean {
    return this.token !== null;
  }

  /** The signed-in person's email, once a sign-in or refresh has answered. */
  personEmail(): string | null {
    return this.email;
  }

  /** The headers the shared client adds: the access token, if there is one. */
  authorisation(): Record<string, string> {
    return this.access ? { Authorization: `Bearer ${this.access.token}` } : {};
  }

  /** Points the shared API client at this session before a call. */
  prepare(): void {
    this.api.connect(() => this.authorisation());
  }

  /** Called when the server ends the session. */
  onEnded(listener: EndListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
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
      if (
        this.over ||
        (event.key !== null && event.key !== this.keys.session)
      ) {
        return;
      }
      const stored = this.readStoredToken();
      if (stored === this.token) {
        return;
      }
      if (stored === null) {
        this.end(this.epoch, null);
        return;
      }
      this.token = stored;
      this.persisted = true;
    };
    target.addEventListener("storage", onStorage);
    return () => target.removeEventListener("storage", onStorage);
  }

  /** Whether the next sign-in must show a fresh credential (set by Sign out). */
  needsFreshCredential(): boolean {
    try {
      return this.storage?.getItem(this.keys.fresh) === "1";
    } catch {
      return false;
    }
  }

  /** The business id this tab last chose, if any. */
  chosenBusiness(): string | null {
    try {
      return this.storage?.getItem(this.keys.business) ?? null;
    } catch {
      return null;
    }
  }

  chooseBusiness(organisationId: string): void {
    try {
      this.storage?.setItem(this.keys.business, organisationId);
    } catch (error) {
      reportError(error, `${this.app}-storage`);
    }
  }

  /** Stores a sign-in: the session token in localStorage, the rest in memory. */
  adopt(login: Login): void {
    this.token = login.session_token;
    this.known = login.session_token;
    this.over = false;
    this.access = {
      token: login.access_token,
      expiresAt: Date.parse(login.access_token_expires_at),
    };
    this.email = login.user.email;
    this.user = login.user.id;
    this.refreshMayBeLost = false;
    try {
      this.storage?.setItem(this.keys.session, login.session_token);
      this.persisted = this.storage !== null;
    } catch (error) {
      // The session still works in memory; only a reload would lose it.
      reportError(error, `${this.app}-storage`);
    }
  }

  /**
   * Stores a sign-in this window just finished. Another session, often another
   * person's, may still be on this phone: it is replaced under the refresh lock, so
   * a renewal in another window cannot write it back, and then revoked on the
   * server, which also refuses its access tokens from then on. The business
   * the last person chose goes too, as on sign-out.
   */
  async takeOver(login: Login): Promise<void> {
    const before = await this.withRefreshLock(() => {
      const stored = this.readStoredToken();
      // A call of the last person still under way must not try again as this one.
      this.epoch += 1;
      this.adopt(login);
      this.askFresh(false);
      return Promise.resolve(stored);
    });
    if (before === null || before === login.session_token) {
      return;
    }
    this.forgetBusiness();
    this.prepare();
    try {
      await this.requestLogout(before);
    } catch (error) {
      // As on sign-out: the phone no longer holds it, whatever the server said.
      reportError(error, `${this.app}-sign-out`);
    }
  }

  /** Asks the server whose session is stored, or null when it cannot say. */
  async whoIsSignedIn(): Promise<SignedIn | null> {
    this.prepare();
    try {
      await this.renewIfNeeded();
    } catch {
      return null; // No connection, or the session has ended (`hasSession` tells).
    }
    return this.person();
  }

  /** Who is signed in here, once a sign-in or refresh has answered. */
  person(): SignedIn | null {
    return this.user === null || this.email === null
      ? null
      : { email: this.email, id: this.user };
  }

  /**
   * Runs one call. Renews the access token first when it is near its end. On a
   * 401 it refreshes once and retries once; a second 401 ends the session.
   */
  async call<T>(run: () => Promise<T>): Promise<T> {
    this.prepare();
    // The call belongs to the person signed in now; neither it nor its retry may
    // run for whoever signs in while it waits.
    const epoch = this.epoch;
    await this.renewIfNeeded();
    if (epoch !== this.epoch) {
      throw sessionEnded();
    }
    const used = this.access?.token ?? null;
    try {
      return await run();
    } catch (error) {
      if (!isUnauthorised(error)) {
        throw error;
      }
      try {
        return await this.again(run, epoch, used);
      } catch (retryError) {
        if (!isUnauthorised(retryError)) {
          throw retryError;
        }
        const stored = this.readStoredToken();
        if (stored === null || stored === this.known) {
          this.end(epoch, this.known);
          throw sessionEnded();
        }
      }
      // Another sign-in on this phone ended that access token. Renewing says whose it
      // is: the same person goes on, and for somebody else the screen names them.
      try {
        return await this.again(run, epoch, this.access?.token ?? null);
      } catch (lastError) {
        if (isUnauthorised(lastError)) {
          this.end(epoch, this.known);
          throw sessionEnded();
        }
        throw lastError;
      }
    }
  }

  /** Runs a refused call once more after a renewal, for the same person only. */
  private async again<T>(
    run: () => Promise<T>,
    epoch: number,
    used: string | null
  ): Promise<T> {
    await this.refresh(used);
    if (epoch !== this.epoch) {
      throw sessionEnded();
    }
    this.prepare();
    return await run();
  }

  /**
   * Signs out the person the screen names (their id, or null when it could not say
   * who), and only them. Another window may have signed somebody else in since: then
   * nobody is signed out and nothing is deleted. `sure` runs once that is settled and
   * before the session ends: the place to delete what the screen counted.
   *
   * It runs inside the refresh lock and revokes the token read from storage under
   * that lock, so a refresh in another instance finishes first and its new token is
   * the one revoked, not the old one it replaced (#3780).
   */
  async signOut(
    named: string | null,
    sure: () => void = () => undefined
  ): Promise<SignOutResult> {
    this.prepare();
    return await this.withRefreshLock(async () => {
      const result = await this.whoLeaves(named);
      if (result !== "signed-out") {
        return result;
      }
      sure();
      this.epoch += 1;
      const token = this.readStoredToken() ?? this.token;
      // Out of storage first: a refresh in another instance that was waiting for the
      // lock then finds it empty and ends, and one that answers later is revoked (it
      // only adopts a token that is still stored).
      this.removeStoredToken();
      this.askFresh(true);
      try {
        if (token !== null) {
          await this.requestLogout(token, { this_device: true });
        }
      } catch (error) {
        reportError(error, `${this.app}-sign-out`);
      }
      this.clear(null);
      return result;
    });
  }

  /** Whether the stored session is still that of the person a sign-out names. */
  private async whoLeaves(named: string | null): Promise<SignOutResult> {
    if (this.over) {
      return "ended";
    }
    const stored = this.readStoredToken();
    if (stored !== null && stored !== this.known) {
      // Another window replaced the token: only the server can say whose it is.
      const epoch = this.epoch;
      this.token = stored;
      this.persisted = true;
      let login: Login;
      try {
        login = await this.requestRefresh(stored);
      } catch (error) {
        if (isRefusedSession(error)) {
          this.end(epoch, stored);
          return "ended";
        }
        if (isLostAnswer(error)) {
          this.refreshMayBeLost = true;
        }
        return "not-checked";
      }
      if (this.overtaken(epoch, stored, login)) {
        return await this.whoLeaves(named); // Asks about what is stored now.
      }
      this.settle(login);
      if (named === null && this.over) {
        return "ended"; // Somebody else's now: "nobody named" does not mean them.
      }
    }
    return (this.user ?? null) === named ? "signed-out" : "somebody-else";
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
    if (this.over) {
      return Promise.reject(sessionEnded());
    }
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
    await this.withRefreshLock(() => this.renewWithLatestToken());
  }

  private async renewWithLatestToken(): Promise<void> {
    if (this.over) {
      throw sessionEnded(); // It ended while this waited for the lock.
    }
    const epoch = this.epoch;
    const stored = this.readStoredToken();
    if (stored !== null) {
      this.token = stored;
    } else if (this.persisted) {
      // The stored token was removed: another instance signed out (or was
      // refused). Do not bring a signed-out session back from memory.
      this.end(epoch, null);
      throw sessionEnded();
    }
    const sessionToken = this.token;
    if (sessionToken === null) {
      throw sessionEnded();
    }
    let login: Login;
    try {
      login = await this.requestRefresh(sessionToken);
    } catch (error) {
      if (isRefusedSession(error)) {
        this.end(epoch, sessionToken);
        throw sessionEnded();
      }
      // The answer may have been lost after the server revoked the old token.
      if (isLostAnswer(error)) {
        this.refreshMayBeLost = true;
      }
      throw error;
    }
    if (this.overtaken(epoch, sessionToken, login)) {
      throw sessionEnded();
    }
    this.settle(login);
    if (this.over) {
      throw sessionEnded();
    }
  }

  /**
   * Whether somebody signed out or in while a refresh of `refreshed` was in flight
   * (#3780), here or in another window. Its answer is then revoked rather than
   * written over what is stored now. Web Locks prevent most of it, where they exist.
   */
  private overtaken(epoch: number, refreshed: string, login: Login): boolean {
    const now = this.readStoredToken();
    const replaced = (this.persisted || now !== null) && now !== refreshed;
    if (epoch === this.epoch && !replaced) {
      return false;
    }
    this.revokeIssued(login.session_token);
    if (now === null) {
      this.end(epoch, null);
    }
    return true;
  }

  /** Keeps a renewed session, or leaves it alone when it is somebody else's now. */
  private settle(login: Login): void {
    const before = this.user;
    this.adopt(login);
    if (before !== null && before !== login.user.id) {
      this.leave(login.user.email);
    }
  }

  /**
   * Somebody else signed in in another window, and the stored session is theirs.
   * This window forgets it without touching the storage, so nothing the first
   * person has on the screen goes out in the other one's name.
   */
  private leave(by: string): void {
    this.forget();
    for (const listener of this.listeners) {
      listener("replaced", by);
    }
  }

  /**
   * The session is over: clear this tab and tell the screen. `refused` is the token
   * the server refused; another one stored since is somebody's live session and stays.
   */
  private end(epoch: number, refused: string | null): void {
    if (epoch !== this.epoch) {
      return;
    }
    const hadSession = this.token !== null;
    const reason: EndReason = this.refreshMayBeLost ? "dropped" : "expired";
    this.clear(refused);
    // The next person on a shared phone must not continue as this one (#3630).
    this.askFresh(true);
    if (hadSession) {
      for (const listener of this.listeners) {
        listener(reason);
      }
    }
  }

  private clear(refused: string | null): void {
    this.forget();
    const stored = this.readStoredToken();
    if (stored !== null && stored !== refused) {
      return; // Somebody signed in meanwhile: their session and business stay.
    }
    this.removeStoredToken();
    this.forgetBusiness();
  }

  /** Drops what this window holds in memory. */
  private forget(): void {
    this.epoch += 1;
    this.over = true;
    this.token = null;
    this.persisted = false;
    this.access = null;
    this.email = null;
    this.user = null;
    this.pending = null;
    this.refreshMayBeLost = false;
  }

  private forgetBusiness(): void {
    try {
      this.storage?.removeItem(this.keys.business);
    } catch (error) {
      reportError(error, `${this.app}-storage`);
    }
  }

  private removeStoredToken(): void {
    try {
      this.storage?.removeItem(this.keys.session);
    } catch (error) {
      reportError(error, `${this.app}-storage`);
    }
  }

  /** Whether the next sign-in on this phone must ask for a fresh credential. */
  private askFresh(on: boolean): void {
    try {
      if (on) {
        this.storage?.setItem(this.keys.fresh, "1");
      } else {
        this.storage?.removeItem(this.keys.fresh);
      }
    } catch (error) {
      reportError(error, `${this.app}-storage`);
    }
  }

  private readStoredToken(): string | null {
    try {
      return this.storage?.getItem(this.keys.session) ?? null;
    } catch {
      return null;
    }
  }

  /** Runs `task` under a cross-instance lock where the browser has Web Locks. */
  private async withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
    const locks =
      typeof navigator === "undefined"
        ? undefined
        : (navigator as { locks?: LockManager }).locks;
    if (!locks) {
      return await task();
    }
    return await locks.request(`${this.keys.session}.refresh`, task);
  }

  /** Revokes a session token a refresh issued but this instance will not keep. */
  private revokeIssued(sessionToken: string): void {
    void this.requestLogout(sessionToken).catch((error: unknown) =>
      reportError(error, `${this.app}-sign-out`)
    );
  }

  private requestRefresh(sessionToken: string): Promise<Login> {
    return this.api.refresh(
      sessionToken,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    );
  }

  private async requestLogout(
    sessionToken: string,
    reach: Pick<LogoutBody, "this_device"> = {}
  ): Promise<void> {
    await this.api.logout(
      { session_token: sessionToken, ...reach },
      AbortSignal.timeout(LOGOUT_TIMEOUT_MS)
    );
  }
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
