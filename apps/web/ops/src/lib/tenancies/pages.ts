import { z } from "zod";

/** What the shared guards need to know about the tenancy pages (#1898). */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const TENANCY_PAGE = new RegExp(
  `^/${SLUG}/tenancies(?:/companies/${ID}|/${ID}(?:/check)?)?$`,
  "u"
);

const REGISTER_PAGES: Record<string, string> = {
  "company-edit": "companies",
  "company-new": "companies",
  contacts: "companies",
  draft: "new",
  list: "lists",
  "unit-edit": "units",
  "unit-new": "units",
  "unit-remove": "units",
};
const REGISTER = /^tenancies\/register\/([a-z-]{1,40})$/u;
const STEP = new RegExp(
  `^tenancies/(${ID})/(start|notice|end|document|withdraw|item|item-back|item-lost|check-start|check-save|check-confirm)$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function tenancyFormPage(org: string, route: string): string | null {
  const [, form = ""] = REGISTER.exec(route) ?? [];
  if (Object.hasOwn(REGISTER_PAGES, form)) {
    return `/${org}/tenancies/${REGISTER_PAGES[form]}`;
  }
  const [, id, step] = STEP.exec(route) ?? [];
  if (!(id && step)) return null;
  const page = step.startsWith("check-") ? "/check" : "";
  return `/${org}/tenancies/${id}${page}`;
}

const contactCompany = z.object({ record: z.uuid() });

export function contactRefusalPage(back: string, raw: unknown): string {
  const company = contactCompany.safeParse(raw);
  return company.success
    ? `${back}/${encodeURIComponent(company.data.record)}`
    : back;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const TENANCY_SUBJECT = {
  "tenancy-check-confirm": "The check is confirmed and closed.",
  "tenancy-check-save":
    "The conditions are saved. A colleague can confirm them.",
  "tenancy-check-start": "The check is started.",
  "tenancy-company": "The company is saved.",
  "tenancy-contacts": "The contacts are saved.",
  "tenancy-document": "The document is added.",
  "tenancy-draft": "The draft is saved.",
  "tenancy-end": "The tenancy has ended.",
  "tenancy-item": "Recorded as handed out.",
  "tenancy-item-back": "Recorded as returned.",
  "tenancy-item-lost": "Recorded as lost.",
  "tenancy-list": "The list is saved.",
  "tenancy-notice": "The notice is recorded.",
  "tenancy-start": "The tenancy has started.",
  "tenancy-unit": "The unit is saved.",
  "tenancy-unit-remove": "The unit is removed.",
  "tenancy-withdraw": "The document is withdrawn.",
} as const;
