/** What the shared guards need to know about the requests (#1892), as in `report-pages.ts`. */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const REQUEST_PAGE = new RegExp(`^/${SLUG}/requests/${ID}$`, "u");

const CHANGE_POST = new RegExp(`^requests/(${ID})/change$`, "u");

/** The page a write route's form is on, or null for another part of the app. */
export function requestFormPage(org: string, route: string): string | null {
  const changed = CHANGE_POST.exec(route);
  return changed ? `/${org}/requests/${changed[1]}` : null;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const REQUEST_SUBJECT = {
  "request-change": "The request is changed.",
} as const;

/** Those with typed text, which a plain post empties. */
export const REQUEST_TYPED = ["request-change"] as const;
