"use client";

import { configureApiClient } from "@barrelsgd/api-client";
import {
  openDeskFor,
  PAGE_ACCOUNT_HEADER,
  pageAccount,
} from "@/lib/desk/page-account";
import { DESK_API_PREFIX } from "@/lib/desk/proxy-rules";

let configured = false;

/**
 * Points the generated client at the desk's allow-listed proxy
 * (`/desk/api/v1/...`), which adds the forecaster's staff token server-side.
 * The browser never holds a token. Every call names `account`, the one the page was
 * opened for; the proxy refuses a change when another account is signed in by then.
 */
export function DeskApiClient({ account }: { account?: string }) {
  if (account) openDeskFor(account);
  if (!configured) {
    configureApiClient({
      baseURL: DESK_API_PREFIX,
      getHeaders: (): Record<string, string> => {
        const id = pageAccount();
        return id ? { [PAGE_ACCOUNT_HEADER]: id } : {};
      },
    });
    configured = true;
  }
  return null;
}
