"use client";

import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
} from "@barrelsgd/ui/components/ui/sheet";
import type { RefObject } from "react";
import { NavLinks } from "@/components/nav-links";
import type { NavItem } from "@/lib/sections";
import { AIRPORT_SITE_URL } from "@/lib/site";

/** The menu of phones and tablets, over the whole screen. Loaded on the first tap by `SiteMenu`. */
export function SiteMenuSheet({
  items,
  open,
  onOpenChange,
  returnFocusRef,
}: {
  readonly items: readonly NavItem[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Focus goes back to the menu button, which is outside the sheet. */
  readonly returnFocusRef: RefObject<HTMLElement | null>;
}) {
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="bg-gaa-blue block overflow-y-auto border-0 text-white data-[side=top]:h-dvh"
        finalFocus={returnFocusRef}
        showCloseButton={false}
        side="top"
      >
        <div className="on-dark px-5 pb-12">
          <div className="flex h-[4.375rem] items-center justify-between">
            <SheetTitle className="font-display text-xl font-extrabold text-white">
              Menu
            </SheetTitle>
            <SheetClose className="text-gaa-navy-ink hover:bg-gaa-gold inline-flex min-h-[2.875rem] cursor-pointer items-center rounded-full bg-white px-5 text-base font-bold">
              Close
            </SheetClose>
          </div>
          <nav aria-label="Main">
            <NavLinks
              items={items}
              layout="stack"
              onNavigate={() => onOpenChange(false)}
            />
          </nav>
          <p className="mt-8 max-w-[40ch] text-lg">
            Flights, parking and travel information are on the airport website.
          </p>
          <a
            className="bg-gaa-gold text-gaa-navy-ink mt-4 inline-flex min-h-13 items-center rounded-full px-6 text-base font-bold hover:bg-white"
            href={AIRPORT_SITE_URL}
          >
            I’m travelling
          </a>
        </div>
      </SheetContent>
    </Sheet>
  );
}
