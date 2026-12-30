"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@barrelsgd/ui/components/ui/dialog";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** The page of this site that a plain click on a link opens in this tab, or null. */
function pageOfClick(event: MouseEvent): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return null;
  }
  const link =
    event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement>("a[href]")
      : null;
  if (!link || link.hasAttribute("download")) return null;
  if (link.target && link.target !== "_self") return null;
  const to = new URL(link.href);
  const here = window.location;
  // Another site is a real page load, which the browser asks about itself.
  if (to.origin !== here.origin) return null;
  if (to.pathname === here.pathname && to.search === here.search) return null;
  return `${to.pathname}${to.search}${to.hash}`;
}

/**
 * Asks before a link or a reload drops what is typed. Show it only while something is.
 * The search box and the Back button change the page without a link: not covered.
 */
export function LeaveQuestion({ what }: { what: string }) {
  const router = useRouter();
  const [next, setNext] = useState<string | null>(null);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const ask = (event: MouseEvent) => {
      const page = pageOfClick(event);
      if (page === null) return;
      event.preventDefault();
      event.stopPropagation();
      setNext(page);
    };
    window.addEventListener("beforeunload", warn);
    // Before the link's own handler, which would change the page.
    document.addEventListener("click", ask, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", ask, true);
    };
  }, []);

  return (
    <Dialog
      onOpenChange={(open) => !open && setNext(null)}
      open={next !== null}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Leave without saving?</DialogTitle>
          <DialogDescription>
            What you typed for {what} is not saved and will be lost.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={() => setNext(null)} variant="outline">
            Stay here
          </Button>
          <Button
            onClick={() => next && router.push(next as Route)}
            variant="destructive"
          >
            Leave and lose it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
