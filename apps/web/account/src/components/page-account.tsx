"use client";

import type { ReactNode } from "react";
import { createContext, useContext } from "react";
import { ACCOUNT_FIELD } from "@/lib/page-account";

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

/** The account of the page as a hidden field. */
export function PageAccountField() {
  return <input name={ACCOUNT_FIELD} type="hidden" value={usePageAccount()} />;
}
