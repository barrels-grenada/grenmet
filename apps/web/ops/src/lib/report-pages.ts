/**
 * What the shared guards need to know about the daily report, the actions and
 * the projects (#1873): which page holds a form, and the words of each outcome.
 */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const REPORT_PAGE = new RegExp(
  `^/${SLUG}/(?:actions|projects|daily(?:/${ID}(?:/edit)?)?)$`,
  "u"
);

const SAVE_POST = new RegExp(`^daily/(${ID})/save$`, "u");
const ACTION_POST = new RegExp(`^actions(?:/${ID}/change)?$`, "u");
const PROJECT_POST = new RegExp(`^projects(?:/${ID}/change)?$`, "u");

/** The page a write route's form is on, or null for another part of the app. */
export function reportFormPage(org: string, route: string): string | null {
  if (route === "daily") return `/${org}/daily`;
  const saved = SAVE_POST.exec(route);
  if (saved) return `/${org}/daily/${saved[1]}/edit`;
  if (ACTION_POST.test(route)) return `/${org}/actions`;
  if (PROJECT_POST.test(route)) return `/${org}/projects`;
  return null;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const REPORT_SUBJECT = {
  "report-start": "The report is open.",
  "report-save": "The report is saved.",
  "action-new": "The action is in the list.",
  "action-change": "The action is changed.",
  "project-new": "The project is in the list.",
  "project-change": "The project is changed.",
} as const;

/** Those with typed text, which a plain post empties. */
export const REPORT_TYPED = [
  "report-save",
  "action-new",
  "project-new",
] as const;
