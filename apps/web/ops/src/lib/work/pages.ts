/** What the shared guards need to know about the work order pages (#1880). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const WORK_PAGE = new RegExp(`^/${SLUG}/work(?:/${ID})?$`, "u");

const ONE = new RegExp(`^work/(${ID})/[a-z]{1,20}$`, "u");

/** The page a write route's form is on, or null for another part of the app. */
export function workFormPage(org: string, route: string): string | null {
  const [, id] = ONE.exec(route) ?? [];
  return id ? `/${org}/work/${id}` : null;
}

/** The forms with text, which the redirect after a plain post empties. */
export const WORK_TYPED = ["work-note", "work-pause", "work-return"] as const;

/** Form codes for the flash cookie, with what a success reads as. */
export const WORK_SUBJECT = {
  "work-check": "The checklist is saved.",
  "work-close": "The work is checked and closed.",
  "work-complete": "The work is finished. Somebody else checks it now.",
  "work-give": "The work order is given out.",
  "work-note": "The note is saved.",
  "work-pause": "The work is paused.",
  "work-photo": "The photo is saved.",
  "work-return": "The work went back, with your reason.",
  "work-start": "The work is started.",
  "work-take": "The work order is yours.",
} as const;
