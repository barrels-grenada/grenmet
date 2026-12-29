"use client";

import type { ReactNode } from "react";
import type { AppTabs } from "./app-bar";
import { AppBar } from "./app-bar";
import type { IconName } from "./icons";

interface AppTopProps<Id extends string> {
  readonly app: string;
  /** The open business; null outside its screens. */
  readonly business: string | null;
  /** The icon before the business. */
  readonly icon: IconName;
  /** What must be read before anything else. */
  readonly notice: string | null;
  readonly onSignOut: () => void;
  readonly onSwitch: () => void;
  readonly person: { readonly email: string | null } | null;
  /** The question before a sign-out that would lose something. */
  readonly question: ReactNode;
  readonly tabs: AppTabs<Id> | null;
  /** Why nobody may leave now. */
  readonly wait?: string | null;
}

/** With room, a business's top line spans the page and a rule closes it. */
const WIDE_LINE =
  "md:border-pwa-rule md:border-b md:pt-[max(0.75rem,env(safe-area-inset-top))] md:pr-[max(1.5rem,env(safe-area-inset-right))] md:pb-3 md:pl-[max(1.5rem,env(safe-area-inset-left))]";

/** The one line at the top of a business app, with what must be read under it. */
export function AppTop<Id extends string>({
  app,
  business,
  icon,
  notice,
  onSignOut,
  onSwitch,
  person,
  question,
  tabs,
  wait = null,
}: AppTopProps<Id>) {
  const waiting = business === null ? null : wait;
  return (
    <>
      <div className={business === null ? "" : WIDE_LINE}>
        <AppBar
          app={app}
          business={
            business === null ? null : { icon, name: business, onSwitch }
          }
          onSignOut={onSignOut}
          person={person}
          tabs={tabs}
          wait={wait}
        />
      </div>
      {notice || question || waiting ? (
        <div className="flex flex-col gap-3 md:mx-auto md:w-full md:max-w-xl md:py-3">
          {waiting ? <p className="text-pwa-muted text-sm">{waiting}</p> : null}
          {notice ? (
            <p
              className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg font-semibold"
              role="alert"
            >
              {notice}
            </p>
          ) : null}
          {question}
        </div>
      ) : null}
    </>
  );
}
