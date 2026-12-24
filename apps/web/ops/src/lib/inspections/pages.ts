/** What the shared guards need to know about the inspection pages (#1881). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const INSPECTION_PAGE = new RegExp(
  `^/${SLUG}/inspections(?:/${ID})?$`,
  "u"
);

/** The write routes of one inspection. */
const ONE = new RegExp(`^inspections/(${ID})/answer$`, "u");

/** The page a write route's form is on, or null for another part of the app. */
export function inspectionFormPage(org: string, route: string): string | null {
  if (route === "inspections") return `/${org}/inspections`;
  const [, id] = ONE.exec(route) ?? [];
  return id ? `/${org}/inspections/${id}` : null;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const INSPECTION_SUBJECT = {
  "inspection-answer": "The answer is saved.",
  "inspection-start": "The inspection is started.",
} as const;
