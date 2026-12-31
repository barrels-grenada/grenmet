"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** Half a pixel of rounding is not "more to see". */
const SLACK = 2;

const BUTTON =
  "ui-press bg-background text-foreground border-border absolute top-1/2 z-10 hidden size-11 -translate-y-1/2 items-center justify-center rounded-full border shadow-card any-pointer-fine:flex aria-disabled:pointer-events-none aria-disabled:opacity-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring print:hidden";

/**
 * A row of cards that goes sideways. A finger or a trackpad moves it; a mouse
 * and the keyboard get one arrow at each side, which leaves when there is
 * nothing further that way. A row that fits shows no arrows. The items are list
 * items (`<li>`) and set their own width.
 */
export function SwipeRow({
  buttonClassName,
  children,
  className,
  label,
}: {
  /** Where the arrows stand, when the middle of the row is not the place. */
  buttonClassName?: string;
  children: React.ReactNode;
  className?: string;
  label: string;
}) {
  const row = useRef<HTMLUListElement>(null);
  const [more, setMore] = useState({ back: false, on: false });

  useEffect(() => {
    const list = row.current;
    if (!list) return;
    const look = () => {
      const back = list.scrollLeft > SLACK;
      const on = list.scrollLeft + list.clientWidth < list.scrollWidth - SLACK;
      setMore((was) =>
        was.back === back && was.on === on ? was : { back, on }
      );
    };
    look();
    list.addEventListener("scroll", look, { passive: true });
    const size = new ResizeObserver(look);
    size.observe(list);
    return () => {
      list.removeEventListener("scroll", look);
      size.disconnect();
    };
  }, []);

  const move = (direction: -1 | 1) => {
    const list = row.current;
    const [first, second] = list?.children ?? [];
    if (!(list && first)) return;
    const step = second
      ? second.getBoundingClientRect().left - first.getBoundingClientRect().left
      : list.clientWidth;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollBy({
      behavior: still ? "auto" : "smooth",
      left: direction * step,
    });
  };

  const overflows = more.back || more.on;
  return (
    <div className="relative" data-slot="swipe-row">
      <ul
        aria-label={label}
        className={cn(
          "focus-visible:ring-ring flex snap-x snap-mandatory [scrollbar-width:none] gap-3 overflow-x-auto overscroll-x-contain outline-none focus-visible:ring-2 focus-visible:ring-inset [&::-webkit-scrollbar]:hidden",
          className
        )}
        ref={row}
        // A row that moves is a stop for the keyboard: its arrow keys scroll it.
        tabIndex={overflows ? 0 : undefined}
      >
        {children}
      </ul>
      {overflows && (
        <>
          <button
            aria-disabled={!more.back}
            aria-label={`${label}: previous`}
            className={cn(BUTTON, "left-2", buttonClassName)}
            onClick={() => move(-1)}
            type="button"
          >
            <ChevronLeftIcon aria-hidden="true" className="size-5" />
          </button>
          <button
            aria-disabled={!more.on}
            aria-label={`${label}: next`}
            className={cn(BUTTON, "right-2", buttonClassName)}
            onClick={() => move(1)}
            type="button"
          >
            <ChevronRightIcon aria-hidden="true" className="size-5" />
          </button>
        </>
      )}
    </div>
  );
}
