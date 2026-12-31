"use client";

import { configureApiClient } from "@barrelsgd/api-client";
import { PAGE_ACCOUNT_HEADER } from "@/lib/page-account";

let account: string | null = null;
let configured = false;

/**
 * The generated client of the service pages, through `/api/v1` of this app. Every call
 * names the account that opened the tab: the first one stays until the page is loaded
 * again, so a save never goes out under the name of who signed in later.
 */
export function startBrowserApi(openedBy: string): void {
  // The server renders for everybody, so nobody's name may stay in its memory.
  if (typeof window === "undefined") return;
  account ??= openedBy;
  if (configured) return;
  configured = true;
  configureApiClient({
    baseURL: "",
    getHeaders: (): Record<string, string> =>
      account ? { [PAGE_ACCOUNT_HEADER]: account } : {},
  });
}
