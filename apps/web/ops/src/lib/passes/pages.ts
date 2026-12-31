/** What the shared guards need to know about the pass pages (#1888). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const PASS_PAGE = new RegExp(
  `^/${SLUG}/passes(?:/${ID}(?:/correct)?)?$`,
  "u"
);

const FORM_PAGES: Record<string, string> = {
  passes: "passes/apply",
  "passes/check": "passes",
  "passes/conditions": "passes/settings",
  "passes/find": "passes",
  "passes/levels": "passes/settings",
  "passes/visitors": "passes/visitors",
};
const VISITOR_STEP = new RegExp(`^passes/visitors/${ID}$`, "u");
const PASS_STEP = new RegExp(
  `^passes/(${ID})/(approve|correct|issue|lost|refuse|return|return-card|revoke)$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function passFormPage(org: string, route: string): string | null {
  if (Object.hasOwn(FORM_PAGES, route)) return `/${org}/${FORM_PAGES[route]}`;
  if (VISITOR_STEP.test(route)) return `/${org}/passes/visitors`;
  const [, id, step] = PASS_STEP.exec(route) ?? [];
  if (!id) return null;
  return `/${org}/passes/${id}${step === "correct" ? "/correct" : ""}`;
}

const NEEDS_SCRIPTS =
  "The answer shows only when scripts are on in this browser.";

/** Form codes for the flash cookie, with what a success reads as. */
export const PASS_SUBJECT = {
  "pass-approve": "The application is approved. The desk can issue the card.",
  "pass-check": NEEDS_SCRIPTS,
  "pass-conditions": "The conditions are published.",
  "pass-correct": "The corrected application is sent.",
  "pass-find": NEEDS_SCRIPTS,
  "pass-issue": "The pass is issued.",
  "pass-level": "The access level is saved.",
  "pass-lost": "The pass is reported lost and is no longer valid.",
  "pass-new": "The application is sent.",
  "pass-refuse": "The application is refused.",
  "pass-return": "The application is sent back for corrections.",
  "pass-return-card": "The card is back.",
  "pass-revoke": "The pass is revoked and is no longer valid.",
  "visitor-new": "The visitor pass is issued.",
  "visitor-return": "The visitor pass is back.",
} as const;

const PREVIOUS = new RegExp(`^${ID}$`, "u");
const ABOUT = /^(?:change_details|renewal|replacement)$/u;

/** The query of the form an application was sent from, so a refusal leads back to it. */
export function aboutQuery(raw: unknown): string {
  const { action, previous_id: id } = (raw ?? {}) as Record<string, unknown>;
  return typeof id === "string" &&
    PREVIOUS.test(id) &&
    typeof action === "string" &&
    ABOUT.test(action)
    ? `?about=${id}&for=${action}`
    : "";
}
