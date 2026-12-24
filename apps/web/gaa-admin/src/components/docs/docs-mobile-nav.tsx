"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@barrelsgd/ui/components/ui/sheet";
import { MenuIcon } from "lucide-react";
import { useRef, useState } from "react";
import type { DocsCollection } from "@/lib/docs/chapters";
import { focusPage } from "./docs-focus";
import { DocsNav } from "./docs-nav";

/** The documentation menu on a phone or tablet. */
export function DocsMobileNav({
  collections,
}: {
  collections: DocsCollection[];
}) {
  const [open, setOpen] = useState(false);
  const chose = useRef(false);

  return (
    <Sheet
      onOpenChange={(next) => {
        if (next) {
          chose.current = false;
        }
        setOpen(next);
      }}
      open={open}
    >
      <SheetTrigger
        render={
          <Button
            aria-label="Menu"
            className="size-10 lg:hidden"
            size="icon"
            variant="ghost"
          />
        }
      >
        <MenuIcon aria-hidden="true" />
      </SheetTrigger>
      <SheetContent
        className="gap-0"
        // Closing without a choice returns focus to the button; choosing a page
        // moves it to the page.
        finalFocus={() => (chose.current ? focusPage() : true)}
        side="left"
      >
        <SheetTitle className="border-b p-4 pr-12">
          Met Office Resource Centre
        </SheetTitle>
        <div className="overflow-y-auto overscroll-contain px-2 pt-2">
          <DocsNav
            collections={collections}
            onNavigate={() => {
              chose.current = true;
              setOpen(false);
            }}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
