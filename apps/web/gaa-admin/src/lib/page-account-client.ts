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
/** From a refusal until a write of this page goes through again. */
let waiting = false;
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
 */
export const waitsForItsAccount = () => waiting;

/** For a page that learns by itself that its person is away, or back. */
export function waitForAccount(waits: boolean) {
  waiting = waits;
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
  client.interceptors.request.use((request) => ({
    ...request,
    headers: { ...request.headers, [PAGE_ACCOUNT_HEADER]: user.id },
  }));
  client.interceptors.response.use((answer) => {
    if (answer.response.ok) waiting = false;
    if (
      answer.response.status === PAGE_ACCOUNT_STATUS &&
      isAccountChanged(answer.data)
    ) {
      waiting = true;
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
