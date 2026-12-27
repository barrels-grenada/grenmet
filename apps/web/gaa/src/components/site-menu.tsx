"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import type { NavItem } from "@/lib/sections";

// Fetched on the first tap, so the dialog code is not in every page's first load.
const SiteMenuSheet = dynamic(
  () => import("@/components/site-menu-sheet").then((m) => m.SiteMenuSheet),
  { ssr: false }
);

/** Menu button for phones and tablets. Stays mounted after the first use so closing can animate and give focus back. */
export function SiteMenu({
  className,
  items,
}: {
  /** From which width the row of links takes over. */
  readonly className: string;
  readonly items: readonly NavItem[];
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          "text-gaa-navy-ink hover:bg-gaa-gold inline-flex min-h-12 cursor-pointer items-center rounded-full bg-white px-5 font-bold",
          className
        )}
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
        ref={buttonRef}
        type="button"
      >
        Menu
      </button>
      {mounted ? (
        <SiteMenuSheet
          items={items}
          onOpenChange={setOpen}
          open={open}
          returnFocusRef={buttonRef}
        />
      ) : null}
    </>
  );
}
