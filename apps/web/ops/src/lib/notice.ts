/** Pages with kept drafts. Slug characters only. */
export const LOG_PAGE_PATH = /^\/[A-Za-z0-9%._~-]+\/log$/u;
export const HANDOVER_LIST_PATH = /^\/[A-Za-z0-9%._~-]+\/log\/handovers$/u;

import { BUDGET_SUBJECT } from "@/lib/budget/pages";
import { env } from "@/lib/env";
import { FLEET_SUBJECT } from "@/lib/fleet/pages";
import { SECURITY_SUBJECT } from "@/lib/guarding/pages";
import { INSPECTION_SUBJECT, INSPECTION_TYPED } from "@/lib/inspections/pages";
import { LOG_START_WORDS } from "@/lib/log-start-words";
import { MAINTENANCE_SUBJECT } from "@/lib/maintenance/pages";
import { PASS_SUBJECT } from "@/lib/passes/pages";
import { PURCHASE_SUBJECT } from "@/lib/purchase/pages";
import { REPORT_SUBJECT, REPORT_TYPED } from "@/lib/report-pages";
import { REQUEST_SUBJECT, REQUEST_TYPED } from "@/lib/requests/pages";
import { TENANCY_SUBJECT } from "@/lib/tenancies/pages";
import { TICKET_SUBJECT } from "@/lib/tickets/pages";
import { WORK_SUBJECT, WORK_TYPED } from "@/lib/work/pages";

/** Name of the flash cookie a write route sets after a real form post. */
export const FLASH_COOKIE = "ops_flash";
export const LOG_START_FLASH_COOKIE = "ops_log_flash";
/** Seconds the flash cookie lives: long enough for the redirect, short enough to never linger. */
export const FLASH_MAX_AGE = 20;
/** A dropped post has the same wording on every return page. */
export const SIGNED_OUT_FLASH = "signed-out.post";

/**
 * The lost-post notice outlives a sign-in, so it names its page. Deployed, the
 * `__Host-` prefix stops other hosts from setting it; it needs `Path=/`.
 */
export function lostCookie(page: string): string {
  const prefix = env.NODE_ENV === "production" ? "__Host-" : "";
  return `${prefix}ops_lost${page.replaceAll("/", ".")}`;
}

/** The notice value for one page: a fresh outcome first, then a lost post. */
export function flashOn(
  jar: { get: (name: string) => { value: string } | undefined },
  page: string
): string | undefined {
  return (jar.get(FLASH_COOKIE) ?? jar.get(lostCookie(page)))?.value;
}

/** The outcome of a no-script form post, worded here so the cookie carries only codes. */
const WORDS: Record<string, string> = {
  ok: "Done.",
  opened: LOG_START_WORDS.opened,
  partial:
    "Saved as a draft but could not be opened. Open it from the incident list.",
  invalid: "Check the form and try again.",
  "too-large": "That was too long to send. Shorten it and try again.",
  forbidden: "Your role does not allow this. Ask an administrator for access.",
  "other-person":
    "Somebody else signed in on this browser after the page was opened, so nothing was saved.",
  "out-of-date":
    "The page was out of date, so nothing was saved. It is up to date now: please do it again.",
  "no-log": "There is no ops log to write to yet. Ask an administrator.",
  "not-found": "Organisation not found.",
  conflict:
    "The incident cannot do that now: it may be closed already, or a required checklist item is not done.",
  unsure:
    "We could not confirm whether this was saved. Look for it on this page before you send it again.",
  failed: "That did not go through. Try again.",
};

const SUBJECT = {
  entry: "Entry added.",
  incident: "Incident opened.",
  action: "Action recorded.",
  check: "Checklist updated.",
  note: "Note added.",
  reopen: "Incident reopened.",
  close: "Incident closed.",
  "log-start": "Log started.",
  comment: "Update added.",
  "handover-withdraw": "Handover withdrawn.",
  "log-airport": "The airport of the log is saved.",
  "log-follow": "Category choice saved.",
  "log-summary": "Daily summary choice saved.",
  ...REPORT_SUBJECT,
  ...TICKET_SUBJECT,
  ...REQUEST_SUBJECT,
  ...BUDGET_SUBJECT,
  ...INSPECTION_SUBJECT,
  ...FLEET_SUBJECT,
  ...PASS_SUBJECT,
  ...SECURITY_SUBJECT,
  ...TENANCY_SUBJECT,
  ...WORK_SUBJECT,
  ...MAINTENANCE_SUBJECT,
  ...PURCHASE_SUBJECT,
  // Safety (one code for each change of an issue).
  "issue-new": "The issue is reported.",
  "issue-stage": "The issue moved to its next step.",
  "issue-close": "The issue is closed.",
  "issue-reopen": "The issue is open again. Assess its risk again.",
  "issue-details": "The issue is changed.",
  "issue-risk": "The risk is recorded.",
  "issue-accept": "The risk is accepted.",
  "issue-investigation": "The investigation is saved.",
  "issue-submit": "The investigation is sent for approval.",
  "issue-approve": "The investigation is approved.",
  "issue-return": "The investigation is sent back.",
  "issue-waive": "Recorded: no investigation is needed.",
  "issue-action": "The corrective action is saved.",
};

export type FormKind = keyof typeof SUBJECT;

function knownForm(form: string): form is FormKind {
  return Object.hasOwn(SUBJECT, form);
}

export interface Notice {
  good: boolean;
  text: string;
}

/** A page's own wording, by form code then result code. */
export type NoticeWords = Partial<
  Record<string, Partial<Record<string, string>>>
>;

/** Forms with a text field, which the redirect after a plain post empties. */
const TYPED: ReadonlySet<FormKind> = new Set([
  "incident",
  "action",
  "note",
  "reopen",
  "comment",
  ...REPORT_TYPED,
  ...REQUEST_TYPED,
]);
/** These lose it with every refusal, a wrong field too. */
const EMPTIED: ReadonlySet<FormKind> = new Set([
  ...INSPECTION_TYPED,
  ...WORK_TYPED,
]);
const REFUSED: ReadonlySet<string> = new Set([
  "conflict",
  "failed",
  "other-person",
  "out-of-date",
  "unsure",
]);
const NOT_KEPT = " The text you typed was not kept.";

export function noticeFrom(
  result: string | undefined,
  form: string | undefined,
  own: NoticeWords = {}
): Notice | null {
  if (!(result && Object.hasOwn(WORDS, result))) return null;
  if (!(form && knownForm(form))) return null;
  if (result === "opened" && form !== "log-start") return null;
  const text =
    own[form]?.[result] ??
    (result === "ok" ? SUBJECT[form] : (WORDS[result] ?? ""));
  const lost =
    (TYPED.has(form) && REFUSED.has(result)) ||
    (EMPTIED.has(form) && result !== "ok");
  return {
    good: result === "ok" || result === "opened",
    text: lost ? `${text}${NOT_KEPT}` : text,
  };
}

/** The cookie value for an outcome: two fixed codes, never free text. */
export function flashValue(result: string, form: FormKind) {
  return `${result}.${form}`;
}

/** Reads a flash cookie value back into a notice (null for anything unknown). */
export function noticeFromFlash(
  value: string | undefined,
  own?: NoticeWords
): Notice | null {
  if (!value) return null;
  if (value === SIGNED_OUT_FLASH) {
    return {
      good: false,
      text: "Your session ended. This was not saved. Please enter it again.",
    };
  }
  const [result, form, ...rest] = value.split(".");
  if (rest.length > 0) return null;
  return noticeFrom(result, form, own);
}
