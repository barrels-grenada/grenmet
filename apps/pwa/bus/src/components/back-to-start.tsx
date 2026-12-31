"use client";

import { leaveApp } from "@barrelsgd/pwa-kit/lib/back-step";
import { useEffect } from "react";

/** Sends this tab to the app's one address, leaving no history entry behind. */
function openStart() {
  leaveApp("/", (url) => window.location.replace(url));
}

/**
 * Any address but "/". Bus has one page, so the tab goes back to it. The static
 * export writes this as `404.html`, which Cloudflare Pages serves for every
 * unknown path, an organisation address such as `/<org>` (ADR-0079) included.
 * The link is for a browser that does not follow.
 */
export function BackToStart({ go = openStart }: { readonly go?: () => void }) {
  useEffect(() => {
    go();
  }, [go]);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-5 px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <p className="text-lg" role="status">
        Opening Bus…
      </p>
      <a
        className="bg-pwa-accent text-pwa-on-accent flex min-h-14 items-center justify-center rounded-xl px-5 text-lg font-semibold"
        href="/"
      >
        Open Bus
      </a>
    </main>
  );
}
