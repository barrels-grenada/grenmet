"use client";

import { useState } from "react";
import { useBackStep } from "../lib/back-step";
import type { CountedWork, ReadWork } from "./shared-phone";
import { SignOutQuestion } from "./shared-phone";

const LINK =
  "text-pwa-accent min-h-11 px-2 font-semibold whitespace-nowrap disabled:opacity-60";

/**
 * The top of a signed-in screen: the app's name, "Switch business" and "Sign out".
 * A sign-out that deletes something says what it deletes first.
 */
export function AccountBar({
  app,
  onSignOut,
  onSwitch,
  work,
}: {
  readonly app: string;
  readonly onSignOut: (counted: readonly CountedWork[]) => unknown;
  /** Null where there is no business to leave. */
  readonly onSwitch: (() => void) | null;
  /** What this person has not finished on this phone. */
  readonly work: ReadWork<CountedWork>;
}) {
  const [asking, setAsking] = useState(false);
  useBackStep(asking, () => setAsking(false));
  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-x-3">
        <p className="text-lg font-semibold">{app}</p>
        <div className="flex items-center gap-2">
          {onSwitch ? (
            <button className={LINK} onClick={onSwitch} type="button">
              Switch business
            </button>
          ) : null}
          <button
            className={LINK}
            onClick={() => {
              if (work().length > 0) {
                setAsking(true);
              } else {
                void onSignOut([]);
              }
            }}
            type="button"
          >
            Sign out
          </button>
        </div>
      </header>
      {asking ? (
        <SignOutQuestion
          onSignOut={async (counted) => {
            await onSignOut(counted);
            setAsking(false);
          }}
          onStay={() => setAsking(false)}
          work={work}
        />
      ) : null}
    </>
  );
}
