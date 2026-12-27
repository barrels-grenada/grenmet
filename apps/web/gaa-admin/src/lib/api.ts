"use client";

import { configureApiClient } from "@barrelsgd/api-client";
import { PAGE_ACCOUNT_HEADER } from "@/lib/page-account";

let initialized = false;
let account: string | null = null;

/** From now on every call of this tab names the account that opened it. */
export function nameAccountOfTab(id: string): void {
  account = id;
}

/** The same for a call that does not go through the shared client. */
export const accountHeaders = (): Record<string, string> =>
  account ? { [PAGE_ACCOUNT_HEADER]: account } : {};

export function initApiClient(): void {
  if (initialized) return;
  configureApiClient({
    baseURL: "",
    getHeaders: accountHeaders,
  });
  initialized = true;
}
