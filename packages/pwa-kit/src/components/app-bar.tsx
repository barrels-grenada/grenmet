"use client";

import { useState } from "react";
import type { IconName } from "./icons";
import { Icon } from "./icons";
import { Sheet } from "./sheet";

interface AppTab<Id extends string> {
  readonly icon: IconName;
  readonly id: Id;
  readonly label: string;
}

/** The app's main screens, for `AppBar`. */
export interface AppTabs<Id extends string> {
  /** Null while none of them is open. */
  readonly current: Id | null;
  readonly items: readonly AppTab<Id>[];
  readonly onTab: (id: Id) => void;
}

interface AppBarProps<Id extends string> {
  readonly app: string;
  /** The open business. Pressing its name goes to the list of businesses. */
  readonly business?: {
    readonly icon: IconName;
    readonly name: string;
    readonly onSwitch: () => void;
  } | null;
  readonly onSignOut: () => void;
  /** Who is signed in. Null hides the account button. */
  readonly person: { readonly email: string | null } | null;
  readonly tabs?: AppTabs<Id> | null;
  /** Why nobody may leave now, such as a sale without an answer. */
  readonly wait?: string | null;
}

/**
 * The one line at the top of a signed-in app: the business, the main screens and
 * the account. On a phone the main screens stand at the bottom, under the thumb,
 * and the page leaves room for them (`pb-[calc(4.25rem+env(safe-area-inset-bottom))]`).
 */
export function AppBar<Id extends string>({
  app,
  business = null,
  onSignOut,
  person,
  tabs = null,
  wait = null,
}: AppBarProps<Id>) {
  const [open, setOpen] = useState(false);
  return (
    <header className="flex min-h-11 items-center gap-2 md:gap-4">
      {business ? (
        <button
          aria-label={`${business.name}, switch business`}
          className="flex min-h-11 min-w-0 items-center gap-2 text-left text-lg font-bold disabled:opacity-60"
          disabled={wait !== null}
          onClick={business.onSwitch}
          type="button"
        >
          <Icon name={business.icon} />
          <span className="truncate">{business.name}</span>
          <Icon className="size-5" name="down" />
        </button>
      ) : (
        <p className="text-lg font-bold">{app}</p>
      )}
      {tabs ? <Tabs app={app} {...tabs} /> : null}
      {person ? (
        <>
          <button
            aria-label="Account"
            className="ml-auto grid size-11 shrink-0 place-items-center"
            onClick={() => setOpen(true)}
            type="button"
          >
            <Icon className="size-7" name="account" />
          </button>
          <Sheet
            closeButton
            onClose={() => setOpen(false)}
            open={open}
            title="Account"
          >
            <p className="text-lg break-words">
              {person.email
                ? `Signed in to ${app} as ${person.email}.`
                : `Signed in to ${app}.`}
            </p>
            {wait === null ? null : (
              <p className="text-pwa-muted text-base">{wait}</p>
            )}
            <button
              className="border-pwa-muted min-h-14 rounded-xl border-2 px-5 text-lg font-semibold disabled:opacity-60"
              disabled={wait !== null}
              onClick={() => {
                setOpen(false);
                onSignOut();
              }}
              type="button"
            >
              Sign out
            </button>
          </Sheet>
        </>
      ) : null}
    </header>
  );
}

function Tabs<Id extends string>({
  app,
  current,
  items,
  onTab,
}: AppTabs<Id> & { readonly app: string }) {
  return (
    <nav
      aria-label={app}
      className="bg-pwa-background border-pwa-rule md:bg-pwa-surface fixed inset-x-0 bottom-0 z-20 flex border-t pb-[env(safe-area-inset-bottom)] md:static md:shrink-0 md:gap-1 md:rounded-xl md:border-0 md:p-1"
    >
      {items.map((item) => (
        <button
          aria-current={current === item.id ? "page" : undefined}
          className={`flex min-h-17 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold md:min-h-11 md:flex-none md:flex-row md:gap-2 md:rounded-lg md:px-4 md:text-base ${
            current === item.id
              ? "text-pwa-accent md:bg-pwa-background md:text-pwa-text md:shadow-sm"
              : "text-pwa-muted"
          }`}
          key={item.id}
          onClick={() => onTab(item.id)}
          type="button"
        >
          <Icon className="size-6 md:size-5" name={item.icon} />
          {item.label}
        </button>
      ))}
    </nav>
  );
}
