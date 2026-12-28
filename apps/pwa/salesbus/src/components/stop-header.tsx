"use client";

import { Icon } from "@barrelsgd/pwa-kit/components/icons";
import type { ReactNode } from "react";

/** The top of one stop: its name and place, and on a phone the way back. */
export function StopHeader({
  children,
  label,
  onBack,
  onSkip = null,
  place,
}: {
  /** What must stay in sight, such as a lost connection. */
  readonly children?: ReactNode;
  readonly label: string;
  /** Null where the stops stand beside it. */
  readonly onBack: (() => void) | null;
  readonly onSkip?: (() => void) | null;
  /** "Stop 2 of 4" */
  readonly place: string;
}) {
  return (
    <div className="bg-pwa-background border-pwa-rule sticky top-0 z-20 -mx-5 flex flex-col gap-2 border-b px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 md:static md:mx-0 md:border-0 md:px-8 md:pt-6 md:pb-2">
      <div className="flex items-center gap-1">
        {onBack ? (
          <button
            aria-label="Back to stops"
            className="grid size-14 shrink-0 place-items-center"
            onClick={onBack}
            type="button"
          >
            <Icon className="size-7" name="left" />
          </button>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="text-xl leading-snug font-bold tracking-tight break-words md:text-2xl">
            {label}
          </h2>
          <p className="text-pwa-muted text-base">{place}</p>
        </div>
        {onSkip ? (
          <button
            className="text-pwa-accent md:border-pwa-rule md:text-pwa-text min-h-14 shrink-0 rounded-xl px-3 text-base font-semibold md:border-2 md:px-5"
            onClick={onSkip}
            type="button"
          >
            Skip stop
          </button>
        ) : null}
      </div>
      {children}
    </div>
  );
}
