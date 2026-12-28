/** What the shared guards need to know about the requests (#1892), as in `report-pages.ts`. */

import { senderRequestId } from "@/lib/requests/found-inputs";

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const REQUEST_PAGE = new RegExp(
  `^/${SLUG}/requests/(?:${ID}|found-items/${ID})$`,
  "u"
);
export const FOUND_ITEMS_PAGE = new RegExp(
  `^/${SLUG}/requests/found-items(?:/${ID})?$`,
  "u"
);

/** Carry only the request that led here through a sign-in. */
export function foundItemsReturnTo(path: string, asked: unknown): string {
  const request = senderRequestId.safeParse(asked).data;
  return request ? `${path}?request=${request}` : path;
}

/** These two are the address of their own page. */
const OWN_PAGE: ReadonlySet<string> = new Set([
  "requests/found-items",
  "requests/settings",
]);
const CHANGE_POST = new RegExp(
  `^requests/((?:found-items/)?${ID})/change$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function requestFormPage(org: string, route: string): string | null {
  if (OWN_PAGE.has(route)) return `/${org}/${route}`;
  const changed = CHANGE_POST.exec(route);
  return changed ? `/${org}/requests/${changed[1]}` : null;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const REQUEST_SUBJECT = {
  "request-change": "The request is changed.",
  "item-new": "The item is recorded. Write its reference on the label.",
  "item-change": "The found item is changed.",
  "request-settings": "The settings are saved.",
} as const;

/** Those with typed text, which a plain post empties. */
export const REQUEST_TYPED = [
  "request-change",
  "item-new",
  "item-change",
  "request-settings",
] as const;
