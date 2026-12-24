"use client";

import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { BackIcon } from "@/components/icons";

/** "‹ Today": leaves a whole-screen page. Says where it goes, not "Back". */
export function BackButton(props: {
  readonly onBack: () => void;
  readonly to: string;
}) {
  return (
    <button
      aria-label={`Back to ${props.to}`}
      className="text-pwa-accent -ml-2 flex min-h-14 max-w-full items-center gap-1 self-start pr-3 text-left text-lg font-semibold active:opacity-80"
      onClick={props.onBack}
      type="button"
    >
      <BackIcon />
      <span className="truncate">{props.to}</span>
    </button>
  );
}

/**
 * The heading of a screen that took the place of another. It takes the focus
 * and the page goes to its top, so a screen reader hears where it is and nobody
 * lands half way down a new screen.
 */
export function ScreenTitle(props: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly id?: string;
  /** False on the first paint, when nothing was replaced. */
  readonly takeFocus?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const take = useRef(props.takeFocus ?? true);
  useEffect(() => {
    if (take.current) {
      document.documentElement.scrollTop = 0;
      heading.current?.focus({ preventScroll: true });
    }
  }, []);
  return (
    <h2
      className={`outline-none ${props.className ?? "text-[1.75rem] leading-tight font-bold tracking-tight"}`}
      id={props.id}
      ref={heading}
      tabIndex={-1}
    >
      {props.children}
    </h2>
  );
}

/** The bar that keeps a screen's main button under the thumb while the list scrolls. */
export function Foot(props: {
  readonly aboveTabs?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={`border-pwa-rule bg-pwa-background sticky -mx-4 mt-auto flex flex-col gap-3 border-t-2 px-4 pt-3 ${
        props.aboveTabs
          ? "bottom-(--tabs-height) pb-3"
          : "bottom-0 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      }`}
    >
      {props.children}
    </div>
  );
}
