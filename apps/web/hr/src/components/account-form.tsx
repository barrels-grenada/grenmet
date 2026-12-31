"use client";

import { checkSignIn } from "@barrelsgd/admin-kit/lib/session-lock";
import type { ComponentProps, ReactNode } from "react";
import { createContext, useContext, useEffect, useState } from "react";
import {
  isPageRefusal,
  NOT_SIGNED_IN,
  PAGE_ACCOUNT_FIELD,
} from "@/lib/page-account";

/** The account that opened this tab, and whether another one was shown since. */
let openedFor: string | null = null;
let changed = false;

/**
 * Whether the tab has only shown pages and layouts of `account`; a reload starts again.
 * `layout` is given so that this is asked again when only the layout changes.
 */
function onlyOf(account: string, layout: string | null): boolean {
  // The server renders for everybody.
  if (typeof window === "undefined") {
    return true;
  }
  openedFor ??= account;
  changed ||= account !== openedFor || (layout ?? account) !== openedFor;
  return !changed;
}

/** The person the layout was read for; null outside of one. */
const LayoutAccount = createContext<string | null>(null);
const PageAccount = createContext<string | null>(null);

/** Around every page of the organisation: `account` is the person the layout was read for. */
export function LayoutAccountProvider({
  account,
  children,
}: {
  account: string;
  children: ReactNode;
}) {
  // Counts as shown, so that a page of the first person does not name them again.
  onlyOf(account, account);
  return <LayoutAccount value={account}>{children}</LayoutAccount>;
}

/**
 * Around every page: `account` is the person the page was read for, or null for one
 * that shows nobody's data. After a link Next keeps the layout and reads only the page.
 * The forms name a person only when the tab has shown nobody else, in the layout or in
 * a page; otherwise every action refuses until the page is loaded again. A page of
 * another person than the tab is not shown at all, unless it was open already: what was
 * typed there stays.
 */
export function PageAccountProvider({
  account,
  children,
}: {
  account: string | null;
  children: ReactNode;
}) {
  const layout = useContext(LayoutAccount);
  const alone = account === null || onlyOf(account, layout);
  const [openedAlone] = useState(alone);
  const differs = account !== null && layout !== null && layout !== account;
  if (!openedAlone || differs) {
    return <OtherPerson />;
  }
  return (
    <PageAccount value={alone && layout === account ? account : null}>
      {children}
    </PageAccount>
  );
}

/** In place of a page that was read for another person than the one who opened the tab. */
function OtherPerson() {
  return (
    <div className="flex max-w-xl flex-col gap-4 text-sm" role="alert">
      <p className="text-base font-medium">Somebody else is signed in now</p>
      <p>
        This tab was opened by another person, so this page is not shown. Load
        it again and check the name at the top. Not you? Sign out and sign in as
        yourself.
      </p>
      <button
        className="hover:bg-muted min-h-11 w-fit rounded-md border px-3 py-1.5"
        onClick={() => window.location.reload()}
        type="button"
      >
        Load the page again
      </button>
    </div>
  );
}

/**
 * A form with a server action that changes something. It names the account that the
 * page was opened for, also with scripts off, and keeps what was typed when the
 * action refuses because another person or nobody is signed in (React empties a form after
 * every action). A one-time code is not kept.
 */
export function AccountForm({
  children,
  onReset,
  state,
  ...props
}: ComponentProps<"form"> & { state: { message: string; status: string } }) {
  const account = useContext(PageAccount);
  useEffect(() => {
    // Has the page's own watch look: it is then unlocked where it is.
    if (state.message === NOT_SIGNED_IN) checkSignIn();
  }, [state]);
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
        if (!event.defaultPrevented) {
          onReset?.(event);
        }
      }}
    >
      <input name={PAGE_ACCOUNT_FIELD} type="hidden" value={account ?? ""} />
      {children}
    </form>
  );
}
