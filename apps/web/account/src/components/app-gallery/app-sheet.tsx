"use client";

import type { MouseEvent, ReactNode } from "react";
import { useRef } from "react";

interface AppSheetProps {
  /** What the sheet shows: built on the server, forms and all. */
  readonly children: ReactNode;
  /**
   * The page that shows the same details without script (`/apps?app=<key>`).
   * The trigger is a real link to it, so the sheet's content is reachable
   * before hydration and with scripts off.
   */
  readonly href: string;
  /** The sheet's accessible name, for example "Events". */
  readonly label: string;
  readonly trigger: ReactNode;
  readonly triggerClassName: string;
  /** Set when the trigger has no text of its own (the three dots). */
  readonly triggerLabel?: string;
}

const SHEET =
  "mx-auto mt-auto mb-0 max-h-[85dvh] w-full max-w-full overflow-y-auto overscroll-contain rounded-t-2xl border border-border bg-popover text-popover-foreground shadow-lg backdrop:bg-black/40 sm:m-auto sm:max-w-sm sm:rounded-2xl";

/**
 * A tile's detail sheet: a link and the native `<dialog>` it opens. The
 * browser does the work (`showModal` keeps focus inside, Escape closes, focus
 * returns to the link), so the only script on the page is this click handler.
 * Without script the link is followed and the page shows the same details. A
 * sheet from the bottom edge on a phone, a centred card from `sm`.
 */
export function AppSheet({
  children,
  href,
  label,
  trigger,
  triggerClassName,
  triggerLabel,
}: AppSheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  function open(event: MouseEvent<HTMLAnchorElement>) {
    const sheet = dialog.current;
    // A new tab, window or download gets the plain page, and so does a click
    // something else already handled or a browser without modal dialogs.
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      typeof sheet?.showModal !== "function"
    ) {
      return;
    }
    try {
      sheet.showModal();
    } catch {
      // The sheet did not open: let the link go to the page that shows it.
      return;
    }
    event.preventDefault();
  }

  return (
    <>
      <a
        aria-haspopup="dialog"
        aria-label={triggerLabel}
        className={triggerClassName}
        href={href}
        onClick={open}
      >
        {trigger}
      </a>
      <dialog aria-label={label} className={SHEET} ref={dialog}>
        {children}
      </dialog>
    </>
  );
}
