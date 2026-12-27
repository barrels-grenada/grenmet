"use client";

import type { ComponentProps, ReactNode } from "react";
import { createContext, useContext } from "react";
import { isPageRefusal, PAGE_ACCOUNT_FIELD } from "@/lib/page-account";

/** The account that opened this tab, and whether another one was shown since. */
let openedFor: string | null = null;
let changed = false;

/** Whether the tab has only shown pages of `account`; a reload starts again. */
function onlyOf(account: string): boolean {
  // The server renders for everybody.
  if (typeof window === "undefined") {
    return true;
  }
  openedFor ??= account;
  changed ||= account !== openedFor;
  return !changed;
}

const LayoutAccount = createContext<string | null>(null);
const PageAccount = createContext<string | null>(null);

/** Around every page: `account` is the person the layout was read for. */
export function LayoutAccountProvider({
  account,
  children,
}: {
  account: string;
  children: ReactNode;
}) {
  return (
    <LayoutAccount value={onlyOf(account) ? account : null}>
      {children}
    </LayoutAccount>
  );
}

/**
 * Around the forms of a page: `account` is the person the page was read for. After a
 * link Next keeps the layout and reads only the page. The forms name a person only when
 * the tab has shown nobody else, in the layout or in a page; otherwise every action
 * refuses until the page is loaded again.
 */
export function PageAccountProvider({
  account,
  children,
}: {
  account: string | undefined;
  children: ReactNode;
}) {
  const layout = useContext(LayoutAccount);
  const same = account !== undefined && onlyOf(account) && layout === account;
  return <PageAccount value={same ? account : null}>{children}</PageAccount>;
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
