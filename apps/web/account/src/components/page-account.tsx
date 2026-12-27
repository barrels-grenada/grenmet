"use client";

import { createClient, getApiClientConfig } from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { createContext, useContext, useMemo } from "react";
import { ensureSameOriginApiClient } from "@/lib/api-client-setup";
import { ACCOUNT_FIELD, PAGE_ACCOUNT_HEADER } from "@/lib/page-account";

const PageAccount = createContext("");

/**
 * Tells the forms of a page which account it was opened for. `AccountPage` gives it
 * the signed-in account as its `key` too, so nothing typed for one account stays on
 * the page when it is drawn again for another.
 */
export function PageAccountProvider({
  account,
  children,
}: {
  readonly account: string;
  readonly children: ReactNode;
}) {
  return <PageAccount value={account}>{children}</PageAccount>;
}

/** Empty outside an account page: the server then refuses the change. */
export function usePageAccount(): string {
  return useContext(PageAccount);
}

/**
 * The client for changes through this app's API proxy, which makes them only for the
 * account the page was opened for.
 */
export function usePageClient() {
  const account = usePageAccount();
  return useMemo(() => {
    ensureSameOriginApiClient();
    return createClient({
      baseURL: getApiClientConfig().baseURL,
      headers: { [PAGE_ACCOUNT_HEADER]: account },
    });
  }, [account]);
}

/** The account of the page as a hidden field. */
export function PageAccountField() {
  return <input name={ACCOUNT_FIELD} type="hidden" value={usePageAccount()} />;
}
