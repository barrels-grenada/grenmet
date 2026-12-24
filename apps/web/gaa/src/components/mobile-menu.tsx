"use client";

import { Menu } from "lucide-react";
import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import type { NavItem } from "@/lib/sections";

// Fetched on the first tap, so the dialog code is not in every page's first load.
const MobileMenuSheet = dynamic(
  () => import("@/components/mobile-menu-sheet").then((m) => m.MobileMenuSheet),
  { ssr: false }
);

/** Menu button for phones and tablets. Stays mounted after the first use so closing can animate and give focus back. */
export function MobileMenu({ items }: { readonly items: readonly NavItem[] }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Open menu"
        className="text-gaa-navy hover:bg-gaa-mist focus-visible:ring-ring inline-flex size-11 items-center justify-center rounded-md outline-none focus-visible:ring-2 xl:hidden"
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
        ref={buttonRef}
        type="button"
      >
        <Menu aria-hidden="true" className="size-6" />
      </button>
      {mounted ? (
        <MobileMenuSheet
          items={items}
          onOpenChange={setOpen}
          open={open}
          returnFocusRef={buttonRef}
        />
      ) : null}
    </>
  );
}
