"use client";

import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
import "@/island/style.css";
import { useEffect, useRef } from "react";

/**
 * The frame the Digital Grenada game draws into. The game and the 3D library
 * load only when this page is open. The game writes into these elements itself,
 * so React never renders their contents again. Leave with a full page load: the
 * game starts once and does not stop.
 */
export function IslandGame() {
  const root = useRef<HTMLDivElement>(null);
  // The game replaces this line, so React must never render it again.
  const loading = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const element = root.current;
    if (!element || element.dataset.started) {
      return;
    }
    element.dataset.started = "true";
    import("@/island/main.js")
      .then(({ start }) => start())
      .catch(() => {
        if (loading.current) {
          loading.current.textContent =
            "The game did not load. Check your connection, then reload the page.";
        }
      });
  }, []);

  return (
    <div className="dg" ref={root}>
      <canvas id="world" />
      <div id="pins" />
      <div aria-hidden="true" id="tags" />
      <header>
        <button className="brand" id="brand" type="button">
          Digital Grenada
        </button>
        <nav aria-label="Game">
          <a aria-label="Back to IT Lab" className="back" href="/it-lab">
            &larr;
          </a>
          <button data-go="practice" type="button">
            Practise
          </button>
          <button data-go="progress" type="button">
            Progress
          </button>
          <button id="lite" type="button">
            2D view
          </button>
        </nav>
      </header>
      <span id={MAIN_CONTENT_ID} tabIndex={-1} />
      <main id="panel" tabIndex={-1}>
        <p ref={loading} role="status">
          Loading the game…
        </p>
      </main>
      <div aria-live="polite" className="sr" id="live" />
    </div>
  );
}
