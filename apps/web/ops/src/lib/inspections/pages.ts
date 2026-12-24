/** What the shared guards need to know about the inspection pages (#1881). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const INSPECTION_PAGE = new RegExp(
  `^/${SLUG}/inspections(?:/${ID})?$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function inspectionFormPage(org: string, route: string): string | null {
  return route === "inspections" ? `/${org}/inspections` : null;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const INSPECTION_SUBJECT = {
  "inspection-start": "The inspection is started.",
} as const;
