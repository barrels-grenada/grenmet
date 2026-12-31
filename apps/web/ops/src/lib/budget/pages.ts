/** What the shared guards need to know about the budget pages (#1894). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const BUDGET_PAGE = new RegExp(
  `^/${SLUG}/budget(?:/${ID}(?:/edit)?)?$`,
  "u"
);

const STEP = new RegExp(
  `^budget/(${ID})/(send|change|cancel|approve|refuse|return|receive)$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function budgetFormPage(org: string, route: string): string | null {
  if (route === "budget/register/ask") return `/${org}/budget/new`;
  if (route === "budget/register/deputy") return `/${org}/budget/deputy`;
  const [, id, step] = STEP.exec(route) ?? [];
  if (!(id && step)) return null;
  return `/${org}/budget/${id}${step === "change" ? "/edit" : ""}`;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const BUDGET_SUBJECT = {
  "budget-approve": "Your approval is recorded.",
  "budget-ask": "The draft is saved. Read it, then send it.",
  "budget-cancel": "The request is cancelled.",
  "budget-change": "The draft is saved. Read it, then send it.",
  "budget-deputy": "The deputy is named and told.",
  "budget-receive": "The request is taken over by the accounts office.",
  "budget-refuse": "The request is refused.",
  "budget-return":
    "The request is back with the person who asked. You see it again once they send it.",
  "budget-send": "The request is sent.",
} as const;
