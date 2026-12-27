"use client";

import { configureApiClient } from "@barrelsgd/api-client";
import { PAGE_ACCOUNT_HEADER } from "@/lib/page-account";

let initialized = false;
let account: string | null = null;

/** Every call names the account that opened this tab: the first one stays. */
export function nameAccountOfTab(id: string): void {
  // The server renders for everybody.
  if (typeof window !== "undefined") account ??= id;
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
