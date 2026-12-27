"use client";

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
  signedIn: { email: string; name: string };
}

let change: AccountChange | null = null;
/** The path that waits: from a refusal until a write goes through again. */
let waitingAt: string | null = null;
/** How often a page began to wait: an answer to a write from before says nothing. */
let waits = 0;
/** Where and when each write went out; its answer can come on another page. */
const writes = new WeakMap<object, { path: string; waits: number }>();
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

export const closeAccountChange = () => setChange(null);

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

/** A client whose calls name `user` as the account of the page. Same-origin `/api`. */
export function accountClient(user: SessionUserPublic) {
  const client = createClient({
    baseURL: "",
    credentials: "same-origin",
    throwOnError: false,
  });
  client.interceptors.request.use((request, call) => {
    if (call) writes.set(call, { path: window.location.pathname, waits });
    return {
      ...request,
      headers: { ...request.headers, [PAGE_ACCOUNT_HEADER]: user.id },
    };
  });
  client.interceptors.response.use((answer, call) => {
    const sent = call && writes.get(call);
    if (answer.response.ok && sent?.waits === waits) waitForAccount(false);
    if (
      answer.response.status === PAGE_ACCOUNT_STATUS &&
      isAccountChanged(answer.data)
    ) {
      // A late answer to another page does not end the wait of the one that is open.
      const late = sent && sent.path !== window.location.pathname;
      if (!(late && waitsForItsAccount())) waitForAccount(true, sent?.path);
      setChange({
        page: { email: user.email, name: user.full_name || user.email },
        signedIn: answer.data.signed_in,
      });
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
