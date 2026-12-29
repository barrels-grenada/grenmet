"use client";

import { leaveApp } from "@barrelsgd/pwa-kit/lib/back-step";
import { useEffect } from "react";
import { PRIMARY_BUTTON } from "@/components/notice";

/** Sends this tab to the app's one address, leaving no history entry behind. */
function openStart() {
  leaveApp("/", (url) => window.location.replace(url));
}

/**
 * Any address but "/". Barrels Parking has one page, so the tab goes back to it.
 * The static export writes this as `404.html`, which Cloudflare Pages serves
 * for every unknown path. The link is for a browser that does not follow.
 */
export function BackToStart({ go = openStart }: { readonly go?: () => void }) {
  useEffect(() => {
    go();
  }, [go]);

  return (
    <main className="pwa-screen mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-5 px-5 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <p className="text-lg font-semibold">Barrels Parking</p>
      <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
        There is no page at this address. Opening Barrels Parking…
      </p>
      <a
        className={`${PRIMARY_BUTTON} flex items-center justify-center`}
        href="/"
      >
        Open Barrels Parking
      </a>
    </main>
  );
}
