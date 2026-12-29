"use client";

import { useEffect } from "react";
import { toast } from "sonner";

/** Whether this click would open another page of this app in this tab. */
function leavesThePage(event: MouseEvent): boolean {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    !(event.target instanceof Element)
  ) {
    return false;
  }
  const link = event.target.closest<HTMLAnchorElement>("a[href]");
  if (
    !link ||
    (link.target && link.target !== "_self") ||
    link.hasAttribute("download") ||
    link.origin !== window.location.origin
  ) {
    return false;
  }
  const here = window.location;
  return !(
    link.hash &&
    link.pathname === here.pathname &&
    link.search === here.search
  );
}

const STAYED =
  "What you typed is not saved. Go back once more to leave without it.";

/** How long after the first press on back a second one leaves. */
const SECOND_PRESS = 10_000;

/** The part of the browser's Navigation API that is used here. */
interface BackOrForward extends Event {
  destination: { sameDocument: boolean };
  navigationType: string;
}

/**
 * While something is typed, the browser asks before the page goes. It asks only for
 * full page loads, so links of the menu, which change the page without one, are left
 * to the browser too. Back and forward to a page of the same load are held once here, and
 * a second press soon after leaves. A browser without the Navigation API leaves at once.
 */
export function useLeaveQuestion(typed: boolean): void {
  useEffect(() => {
    if (!typed) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    function leaveToBrowser(event: MouseEvent) {
      // Before the link's own handler, which would change the page itself.
      if (leavesThePage(event)) event.stopPropagation();
    }
    let held = Number.NEGATIVE_INFINITY;
    function stayOnce(event: Event) {
      const { destination, navigationType } = event as BackOrForward;
      if (
        navigationType === "traverse" &&
        destination.sameDocument &&
        event.cancelable &&
        Date.now() - held > SECOND_PRESS
      ) {
        event.preventDefault();
        held = Date.now();
        toast.warning(STAYED);
      }
    }
    const { navigation } = window as { navigation?: EventTarget };
    navigation?.addEventListener("navigate", stayOnce);
    window.addEventListener("beforeunload", warn);
    window.addEventListener("click", leaveToBrowser, true);
    return () => {
      navigation?.removeEventListener("navigate", stayOnce);
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("click", leaveToBrowser, true);
    };
  }, [typed]);
}
