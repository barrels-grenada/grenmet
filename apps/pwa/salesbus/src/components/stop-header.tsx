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
  readonly place: string | null;
}) {
  return (
    <div className="bg-pwa-background border-pwa-rule -mx-5 flex shrink-0 flex-col gap-2 border-b px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 md:mx-0 md:border-0 md:px-5 md:pt-3 xl:px-6 xl:pt-6 [@media(max-height:480px)]:gap-1 [@media(max-height:480px)]:pt-[max(0.25rem,env(safe-area-inset-top))] [@media(max-height:480px)]:pb-1">
      <div className="flex items-center gap-1">
        {onBack ? (
          <button
            aria-label="Back to stops"
            className="grid size-14 shrink-0 place-items-center [@media(max-height:480px)]:size-11"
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
          {place ? <p className="text-pwa-muted text-base">{place}</p> : null}
        </div>
        {onSkip ? (
          <button
            className="text-pwa-accent md:border-pwa-rule md:text-pwa-text min-h-14 shrink-0 rounded-xl px-3 text-base font-semibold md:border-2 md:px-5 [@media(max-height:480px)]:min-h-11"
            onClick={onSkip}
            type="button"
          >
            Skip stop
          </button>
        ) : null}
      </div>
      <div className="empty:hidden md:[@media(max-height:480px)]:[&_p]:py-1">
        {children}
      </div>
    </div>
  );
}
