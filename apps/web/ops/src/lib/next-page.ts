/**
 * The address to open after a form went through. When it is the page the person
 * is on, the part after `#` is dropped: with it the browser only scrolls, and the
 * page would keep showing the list from before.
 */
export function nextPage(to: string | undefined, here: string): string {
  const current = new URL(here);
  const next = new URL(to ?? here, here);
  if (
    next.origin === current.origin &&
    next.pathname === current.pathname &&
    next.search === current.search
  ) {
    next.hash = "";
  }
  return next.href;
}

/** Leaves the page for good: the way back does not lead to it. */
export function leaveFor(address: string) {
  window.location.replace(address);
}

/** Reads the page again from the server. */
export function readAgain() {
  window.location.reload();
}

/** Leaves the page. Apart, so a check can see where a form goes. */
export function goTo(address: string) {
  window.location.assign(address);
}
