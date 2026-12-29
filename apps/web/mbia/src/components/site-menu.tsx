"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";

// The Sheet (base-ui dialog) and its links are fetched on the first tap, so
// they stay out of the first-load JavaScript of every page.
const SiteMenuSheet = dynamic(
  () => import("@/components/site-menu-sheet").then((m) => m.SiteMenuSheet),
  { ssr: false }
);

/** The Menu button. The panel mounts once opened and then stays mounted so its close transition and focus return work. */
export function SiteMenu() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className="bg-gaa-ink hover:bg-gaa-deep inline-flex min-h-[2.875rem] cursor-pointer items-center rounded-lg px-5 pt-0.5 font-extrabold text-white"
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
        ref={triggerRef}
        type="button"
      >
        Menu
      </button>
      {mounted ? (
        <SiteMenuSheet
          onOpenChange={setOpen}
          open={open}
          returnFocusRef={triggerRef}
        />
      ) : null}
    </>
  );
}
