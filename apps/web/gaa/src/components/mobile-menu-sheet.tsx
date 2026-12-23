"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@barrelsgd/ui/components/ui/sheet";
import type { RefObject } from "react";
import { NavLinks } from "@/components/nav-links";
import type { NavItem } from "@/lib/sections";
import { AIRPORT_SITE_URL } from "@/lib/site";

/** The phone menu. Loaded on the first tap by `MobileMenu`. */
export function MobileMenuSheet({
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
        className="border-gaa-rule w-80 max-w-[85vw] overflow-y-auto [&>button]:size-11"
        finalFocus={returnFocusRef}
        side="right"
      >
        <SheetHeader>
          <SheetTitle className="font-display text-gaa-navy text-left">
            Menu
          </SheetTitle>
        </SheetHeader>
        <nav aria-label="Main" className="px-4">
          <NavLinks
            items={items}
            layout="stack"
            onNavigate={() => onOpenChange(false)}
          />
        </nav>
        <div className="mt-4 px-4 pb-8">
          <p className="text-gaa-muted mb-3 text-sm leading-relaxed">
            Flights, parking and travel information are on the airport website.
          </p>
          <Button asChild className="w-full" size="touch">
            <a href={AIRPORT_SITE_URL}>Airport website</a>
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
