/** What the shared guards need to know about the inspection pages (#1881). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const INSPECTION_PAGE = new RegExp(
  `^/${SLUG}/inspections(?:/${ID}(?:/finish)?|/checklists/${ID}(?:/points(?:/${ID})?)?)?$`,
  "u"
);

/** The write routes of one inspection. */
const ONE = new RegExp(
  `^inspections/(${ID})/(answer|correction|finish|pause|resume)$`,
  "u"
);

/** The write routes of the checklists and the plans, for the people who set them up. */
const SETUP = new RegExp(
  `^inspections/(?:(checklists)(?:/(${ID})/[a-z]{1,20})?|(plans)(?:/${ID}/[a-z]{1,20})?)$`,
  "u"
);

/** The write routes of one finding; their forms are on the list. */
const FINDING = new RegExp(
  `^inspections/findings/${ID}/(?:not-solved|order|solve)$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function inspectionFormPage(org: string, route: string): string | null {
  if (route === "inspections") return `/${org}/inspections`;
  if (FINDING.test(route)) return `/${org}/inspections/findings`;
  const [, checklists, checklist, plans] = SETUP.exec(route) ?? [];
  if (checklists || plans) {
    const at = `/${org}/inspections/${checklists ?? plans}`;
    return checklist ? `${at}/${checklist}` : at;
  }
  const [, id, act] = ONE.exec(route) ?? [];
  if (!id) return null;
  return `/${org}/inspections/${id}${act === "finish" ? "/finish" : ""}`;
}

/** The forms with text, which the redirect after a plain post empties. */
export const INSPECTION_TYPED = [
  "checklist-describe",
  "checklist-new",
  "checklist-part",
  "checklist-point",
  "finding-not-solved",
  "finding-solve",
  "inspection-answer",
  "inspection-correction",
  "plan-change",
  "plan-new",
] as const;

/** Form codes for the flash cookie, with what a success reads as. */
export const INSPECTION_SUBJECT = {
  "finding-not-solved":
    "Your note is saved. The finding is open again, and work can be asked for.",
  "finding-solve": "The finding is solved. It is no longer in this list.",
  "finding-order": "The work order is asked for. It is on its way.",
  "inspection-answer": "The answer is saved.",
  "inspection-correction": "The correction is saved.",
  "inspection-finish": "The inspection is finished.",
  "inspection-pause": "The inspection is paused.",
  "inspection-resume": "The inspection goes on.",
  "inspection-start": "The inspection is started.",
  "checklist-describe": "The name and description are saved.",
  "checklist-move": "The order is changed.",
  "checklist-new":
    "The draft is made. Check every point before it is published.",
  "checklist-part": "The name of the part is saved.",
  "checklist-point": "The point is saved.",
  "checklist-publish":
    "The checklist is published. New rounds use it from now on.",
  "checklist-remove": "The point is removed.",
  "plan-change": "The plan is changed.",
  "plan-new": "The plan is made.",
  "plan-pause": "The plan is paused. It asks for no more rounds.",
  "plan-resume": "The plan asks for rounds again.",
} as const;
