"use client";

import { checkSignIn } from "@barrelsgd/admin-kit/lib/session-lock";
import type { BrowserSession } from "@barrelsgd/api-client";
import { createClient } from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import { useSessionUser } from "@barrelsgd/auth";
import { useMemo, useSyncExternalStore } from "react";
import type { AccountChangedBody } from "./page-account";
import {
  ACCOUNT_CHANGED,
  PAGE_ACCOUNT_HEADER,
  PAGE_ACCOUNT_STATUS,
} from "./page-account";

/** A refused write: who the page was opened for, and who is signed in now. */
export interface AccountChange {
  page: { email: string; name: string };
  /** Null when only the id of that account is known. */
  signedIn: { email: string; name: string } | null;
}

let change: AccountChange | null = null;
/** The path that waits: from a refusal until a write goes through again. */
let waitingAt: string | null = null;
/** How often a page began to wait: an answer to a write from before says nothing. */
let waits = 0;
/** Where and when each write went out; its answer can come on another page. */
interface SentWrite {
  path: string;
  waits: number;
}
/** The writes that wait for an answer. */
const writes = new WeakMap<object, SentWrite>();
const listeners = new Set<() => void>();

function setChange(next: AccountChange | null) {
  change = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Whether this page waits for its own person to sign in again in another tab. Until
 * then it must not go to the sign-in page by itself: what was typed is only here.
 * Any other page of the tab holds nothing typed and goes there as always.
 */
export const waitsForItsAccount = () =>
  waitingAt !== null && waitingAt === window.location.pathname;

/** For a page that learns by itself that its person is away, or back. */
export function waitForAccount(away: boolean, path = window.location.pathname) {
  if (away) waits += 1;
  waitingAt = away ? path : null;
}

/** Take this before a write goes out, and give it back with the answer. */
export const beforeWrite = (): SentWrite => ({
  path: window.location.pathname,
  waits,
});

/** The write went through: the page waits no longer, unless that began after it. */
export function writeWentThrough(sent: SentWrite) {
  if (sent.waits === waits) waitForAccount(false);
}

/**
 * For a call outside React Query: when it was refused because the sign-in is locked or
 * over, the page is covered now and not at its next check. What was typed stays.
 */
export function checkIfRefused(answer: { status: number } | undefined) {
  if (answer?.status === 401 && !waitsForItsAccount()) checkSignIn();
}

export const closeAccountChange = () => setChange(null);

/** A call of the page at `path` was refused: that page waits for its account. */
export function waitAfterRefusal(path?: string) {
  // A late answer to another page does not end the wait of the one that is open.
  const late = path !== undefined && path !== window.location.pathname;
  if (!(late && waitsForItsAccount())) waitForAccount(true, path);
}

/** Tells the person that a write of the page of `user` was refused, and why. */
export function showAccountChange(
  user: SessionUserPublic,
  signedIn: AccountChange["signedIn"],
  path?: string
) {
  waitAfterRefusal(path);
  setChange({ page: pageOf(user), signedIn });
}

/** The last write refused for this reason, until the person closes the message. */
export function useAccountChange(): AccountChange | null {
  return useSyncExternalStore(
    subscribe,
    () => change,
    () => null
  );
}

function isAccountChanged(body: unknown): body is AccountChangedBody {
  return (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    body.code === ACCOUNT_CHANGED
  );
}

/** A write that this page did not send, because another account is signed in now. */
export class AccountChangedError extends Error {
  /** An expected answer, as a refusal by the server is: not for the error reports. */
  readonly status = PAGE_ACCOUNT_STATUS;

  constructor() {
    super(
      "Not done: another person is signed in now. What you typed is still here."
    );
  }
}

type Person = AccountChangedBody["signed_in"];

const pageOf = (user: SessionUserPublic) => ({
  email: user.email,
  name: user.full_name || user.email,
});

/**
 * The headers of a JSON write through `/_backend/` in the name of `user`, the account
 * of the page. `readSession` asks for the session just before the write. The API
 * refuses the CSRF token on any other session, so nobody can sign in between this
 * check and the write.
 * Throws, and lets `AccountChanged` tell the person, when the session is another
 * account's. A call that the page makes by itself, such as the preview after a
 * publication, is `quiet`: "Not done" would then be read as the publication, so the
 * caller says itself what was not made.
 */
export async function namedWriteHeaders(
  user: SessionUserPublic,
  readSession: () => Promise<BrowserSession>,
  { quiet = false }: { quiet?: boolean } = {}
) {
  const sent = beforeWrite();
  const session = await readSession();
  if (session.userId === user.id) {
    writeWentThrough(sent);
  } else {
    if (quiet) waitAfterRefusal(sent.path);
    else showAccountChange(user, null, sent.path);
    throw new AccountChangedError();
  }
  return {
    "Content-Type": "application/json",
    "X-CSRF-Token": session.csrfToken,
    [PAGE_ACCOUNT_HEADER]: user.id,
  };
}

/** A client whose calls name `user` as the account of the page. Same-origin `/api`. */
export function accountClient(user: SessionUserPublic) {
  const client = createClient({
    baseURL: "",
    credentials: "same-origin",
    throwOnError: false,
  });
  client.interceptors.request.use((request, call) => {
    if (call) writes.set(call, beforeWrite());
    return {
      ...request,
      headers: { ...request.headers, [PAGE_ACCOUNT_HEADER]: user.id },
    };
  });
  client.interceptors.response.use((answer, call) => {
    const sent = call && writes.get(call);
    if (answer.response.ok && sent) writeWentThrough(sent);
    checkIfRefused(answer.response);
    if (
      answer.response.status === PAGE_ACCOUNT_STATUS &&
      isAccountChanged(answer.data)
    ) {
      showAccountChange(user, answer.data.signed_in, sent?.path);
    }
    return answer;
  });
  return client;
}

export type AccountClient = ReturnType<typeof accountClient>;

/**
 * The client for writes that put a name on a record: pass it as `client`. The server
 * refuses the write when somebody else is signed in by then, and `AccountChanged`
 * tells the person.
 */
export function useAccountClient() {
  const user = useSessionUser();
  return useMemo(() => accountClient(user), [user]);
}

/**
 * The same for a server action that puts a name on a record: it gets the account of
 * the page, checks it with `clientForAccount`, and answers with `signedIn` when
 * somebody else is signed in by then.
 */
export function useNamedAction() {
  const user = useSessionUser();
  return async <T extends { signedIn?: Person } | object>(
    action: (account: string) => Promise<T>
  ): Promise<T> => {
    const sent = { path: window.location.pathname, waits };
    const outcome = await action(user.id);
    if ("signedIn" in outcome && outcome.signedIn) {
      showAccountChange(user, outcome.signedIn, sent.path);
    } else if (!("error" in outcome) && sent.waits === waits) {
      waitForAccount(false);
    }
    return outcome;
  };
}
