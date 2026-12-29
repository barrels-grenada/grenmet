import type { MouseEvent } from "react";

/**
 * Moves within the first page: "/", "/#departures" or "/#arrivals".
 *
 * A plain link to a place makes a history entry that the router of Next.js does
 * not know, so the Back button from a later page changed the address and left
 * that page standing. `pushState` gives the entry the state that the router
 * needs; the event tells the journey (`journey.tsx`) about the new address.
 */
function goToPlace(href: string): void {
  const oldURL = window.location.href;
  const newURL = new URL(href, oldURL);
  if (newURL.href !== oldURL) {
    window.history.pushState(null, "", href);
  }
  const place = document.getElementById(newURL.hash.slice(1));
  if (place) {
    place.scrollIntoView();
    // The next Tab goes on from here, as after a plain link.
    place.focus({ preventScroll: true });
  } else {
    window.scrollTo(0, 0);
  }
  window.dispatchEvent(
    new HashChangeEvent("hashchange", { newURL: newURL.href, oldURL })
  );
}

/** For a click on a link to the first page. Elsewhere the link works by itself. */
export function onHomePlaceClick(
  event: MouseEvent<HTMLAnchorElement>,
  href: string
): void {
  const plain =
    event.button === 0 &&
    !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
  if (plain && !event.defaultPrevented && window.location.pathname === "/") {
    event.preventDefault();
    goToPlace(href);
  }
}
