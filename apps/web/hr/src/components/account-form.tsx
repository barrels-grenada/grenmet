"use client";

import type { ComponentProps, ReactNode } from "react";
import { createContext, useContext, useState } from "react";
import { isPageRefusal, PAGE_ACCOUNT_FIELD } from "@/lib/page-account";

/** The account that opened this tab; a reload starts again. */
let openedFor: string | null = null;

const PageAccount = createContext<string | null>(null);

/**
 * Around every page that has forms: `account` is the person the layout was read for.
 * When that is no longer the person who opened the tab, its forms name nobody, so every
 * action refuses until the page is loaded again.
 */
export function PageAccountProvider({
  account,
  children,
}: {
  account: string;
  children: ReactNode;
}) {
  const [first] = useState(() => {
    // The server renders for everybody.
    if (typeof window === "undefined") {
      return account;
    }
    openedFor ??= account;
    return openedFor;
  });
  return (
    <PageAccount value={first === account ? first : null}>
      {children}
    </PageAccount>
  );
}

/**
 * A form with a server action that changes something. It names the account that the
 * page was opened for, also with scripts off, and keeps what was typed when the
 * action refuses because another person is signed in (React empties a form after
 * every action). A one-time code is not kept.
 */
export function AccountForm({
  children,
  state,
  ...props
}: ComponentProps<"form"> & { state: { message: string; status: string } }) {
  const account = useContext(PageAccount);
  return (
    <form
      {...props}
      onReset={(event) => {
        if (isPageRefusal(state)) {
          event.preventDefault();
          for (const code of event.currentTarget.querySelectorAll<HTMLInputElement>(
            'input[autocomplete="one-time-code"]'
          )) {
            code.value = "";
          }
        }
      }}
    >
      <input name={PAGE_ACCOUNT_FIELD} type="hidden" value={account ?? ""} />
      {children}
    </form>
  );
}
