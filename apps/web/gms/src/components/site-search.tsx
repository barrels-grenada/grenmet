"use client";

import { SearchIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import type { ComponentType } from "react";
import { useEffect, useRef, useState } from "react";
import { reportError } from "@/lib/report-error";
import { cn } from "@/lib/utils";

type SearchDialog = ComponentType<{
  onOpenChange: (open: boolean) => void;
  open: boolean;
}>;

/**
 * Fetches the dialog (command list, dialog primitives, search ranking). It is
 * asked for on first use, so it stays out of the first-load JavaScript of
 * every page. It is an overlay that is closed at first paint: nothing on the
 * page waits for it or moves when it arrives.
 */
function importSearchDialog(): Promise<SearchDialog> {
  return import("@/components/site-search-dialog").then(
    (module) => module.SiteSearchDialog
  );
}

function isTyping(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/**
 * Site search: the masthead button and the `/` key. The dialog itself is
 * `SiteSearchDialog`, fetched on first use and then kept mounted so its close
 * transition and focus return work.
 *
 * The download is a promise this component holds, not a lazy component, so a
 * failure never throws into the page: the visitor goes to the `/search` page
 * instead, and the next open asks for the dialog again.
 */
export function SiteSearch({
  className,
  load = importSearchDialog,
}: {
  className?: string;
  /** How the dialog is fetched; tests pass their own. */
  load?: () => Promise<SearchDialog>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [Dialog, setDialog] = useState<SearchDialog | null>(null);
  /** The download in flight or done; cleared on failure so it is retried. */
  const download = useRef<Promise<SearchDialog> | null>(null);
  /** An open is waiting for the download; further asks are ignored. */
  const opening = useRef(false);
  /** The visitor left the page; a late failure must not navigate. */
  const unmounted = useRef(false);

  function fetchDialog(): Promise<SearchDialog> {
    download.current ??= load().then(
      (component) => {
        setDialog(() => component);
        return component;
      },
      (error: unknown) => {
        download.current = null;
        throw error;
      }
    );
    return download.current;
  }

  /** Starts the download early (pointer over the button, keyboard focus). */
  function warm() {
    fetchDialog().catch(() => {
      // Nothing was asked for yet, so nothing is shown. Opening the search
      // starts a new download and handles its failure.
    });
  }

  function openSearch() {
    if (Dialog) {
      setOpen(true);
      return;
    }
    if (opening.current) return;
    opening.current = true;
    setLoading(true);
    fetchDialog()
      .then(
        () => setOpen(true),
        (error: unknown) => {
          // Offline, or a release replaced the file: search on its own page.
          // A visitor who has already left this page is not pulled back.
          try {
            reportError(error, "site-search");
          } finally {
            if (!unmounted.current) router.push("/search");
          }
        }
      )
      .catch(() => {
        // Reporting or the navigation itself failed: nothing more to try,
        // and it must not surface as an unhandled rejection.
      })
      .finally(() => {
        opening.current = false;
        setLoading(false);
      });
  }

  // Set on mount as well as cleared on unmount, so a development double
  // mount leaves it correct.
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  // No dependency list: the listener always calls the current openSearch.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "/" && !isTyping(event.target)) {
        event.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <>
      <button
        aria-busy={loading}
        aria-keyshortcuts="/"
        aria-label="Search the site"
        className={cn(
          "hover:bg-gm-text-inverse/10 flex size-11 items-center justify-center rounded-md",
          className
        )}
        onClick={openSearch}
        onFocus={warm}
        onPointerEnter={warm}
        type="button"
      >
        <SearchIcon
          aria-hidden="true"
          className={cn("size-5", loading && "motion-safe:animate-pulse")}
        />
      </button>
      {/* Always in the page so the wait is announced; takes no space. */}
      <span className="sr-only" role="status">
        {loading ? "Loading search…" : ""}
      </span>
      {Dialog ? <Dialog onOpenChange={setOpen} open={open} /> : null}
    </>
  );
}
