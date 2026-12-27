"use client";

import { configureApiClient } from "@barrelsgd/api-client";
import { PAGE_ACCOUNT_HEADER } from "@/lib/page-account";

let initialized = false;
let account: string | null = null;

/** From now on every call of this tab names the account that opened it. */
export function nameAccountOfTab(id: string): void {
  account = id;
}

export function initApiClient(): void {
  if (initialized) return;
  configureApiClient({
    baseURL: "",
    getHeaders: (): Record<string, string> =>
      account ? { [PAGE_ACCOUNT_HEADER]: account } : {},
  });
  initialized = true;
}
