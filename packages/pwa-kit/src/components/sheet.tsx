"use client";

import type { ReactNode, RefObject } from "react";
import { useId, useRef, useState } from "react";
import { Drawer } from "vaul";
import { useBackStep } from "../lib/back-step";
import { Icon } from "./icons";

interface SheetProps {
  readonly children: ReactNode;
  /** A button to leave, for a sheet that has no Cancel of its own. */
  readonly closeButton?: boolean;
  /** Where focus goes when the sheet opens, such as its first field. */
  readonly initialFocus?: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly open: boolean;
  readonly title: string;
}

/**
 * A bottom sheet that behaves like a phone's own: it slides up, follows the
 * finger, and a drag down, a tap outside, Escape or the phone's Back closes it. Focus starts in
 * `initialFocus` (or the sheet) and stays inside. On closing it goes back to the
 * button that opened the sheet, unless something else took it meanwhile. The
 * sheet does this itself: Vaul leaves the focus behind the sheet, and Radix
 * gives it back only to its own trigger.
 *
 * The children are created afresh on every opening, even one that starts
 * while the sheet is still sliding away, so a half-typed value or an old error
 * never carries over.
 *
 * `after:hidden!`: Vaul paints a strip below its drawer for one that touches the
 * screen's edge. This sheet floats, so the strip would show under it.
 *
 * On a tablet or computer it keeps a phone's width, in the middle. It is never
 * taller than the screen: a long one, or a phone on its side, scrolls inside.
 */
export function Sheet({
  children,
  closeButton = false,
  initialFocus,
  onClose,
  open,
  title,
}: SheetProps) {
  const titleId = useId();
  useBackStep(open, onClose);
  const [wasOpen, setWasOpen] = useState(open);
  const [opening, setOpening] = useState(0);
  const sheet = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOpening(opening + 1);
    }
  }

  return (
    <Drawer.Root
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      open={open}
    >
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-black/70" />
        <Drawer.Content
          aria-describedby={undefined}
          aria-labelledby={titleId}
          className="bg-pwa-surface fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 mx-auto flex max-h-[calc(100dvh-1.5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] max-w-xl flex-col gap-4 overflow-y-auto overscroll-contain rounded-3xl px-5 pt-3 pb-5 outline-none after:hidden!"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // Something else may have taken the focus by now, such as a result
            // that replaced this sheet. It keeps it.
            const taken =
              document.activeElement !== null &&
              document.activeElement !== document.body;
            if (!taken && opener.current instanceof HTMLElement) {
              opener.current.focus();
            }
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            opener.current = document.activeElement;
            (initialFocus?.current ?? sheet.current)?.focus();
          }}
          ref={sheet}
        >
          <Drawer.Handle className="bg-pwa-rule! mx-auto h-1.5! w-12! rounded-full" />
          <div className="flex items-center justify-between gap-3">
            <Drawer.Title className="text-xl font-semibold" id={titleId}>
              {title}
            </Drawer.Title>
            {closeButton ? (
              <button
                aria-label="Close"
                className="-my-2 -mr-2.5 grid size-11 shrink-0 place-items-center"
                onClick={onClose}
                type="button"
              >
                <Icon name="close" />
              </button>
            ) : null}
          </div>
          <div className="contents" key={opening}>
            {children}
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
