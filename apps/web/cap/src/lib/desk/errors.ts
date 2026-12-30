import { twoStepProblemIn } from "@barrelsgd/ui/lib/two-step-refusal";
import { checkWords } from "@/lib/desk/check-words";
import { ACCOUNT_CHANGED, PAGE_OUT_OF_DATE } from "@/lib/desk/page-account";

/**
 * Turns a failed desk request into words a forecaster can act on. FastAPI
 * returns `{detail: string}` for its own refusals and, for a malformed request,
 * `{detail: "Validation error", errors: [{loc, msg}]}`; both 422s are listed
 * item by item.
 */
export interface DeskError {
  /** Each problem on its own line (schema errors, validation failures). */
  items: string[];
  /** What kind of problem, so the caller can offer the right next step. */
  kind:
    | "account"
    | "changed"
    | "imported-confirm"
    | "not-allowed"
    | "schema"
    | "session"
    | "state"
    | "two-step"
    | "unavailable"
    | "validation";
  status: number | null;
  title: string;
}

const SCHEMA_PREFIX =
  "CAP XML does not conform to the official CAP 1.2 schema:";
const VALIDATION_PREFIX = "Validation failed:";

function readStatus(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error) {
    const { status } = error as { status: unknown };
    return typeof status === "number" ? status : null;
  }
  return null;
}

function readCode(error: unknown): string | null {
  if (!(error && typeof error === "object" && "data" in error)) return null;
  const { data } = error as { data: unknown };
  if (!(data && typeof data === "object")) return null;
  const { code } = data as { code?: unknown };
  return typeof code === "string" ? code : null;
}

/** The API's code for a warning that was edited after the page read it. */
export const ALERT_CHANGED = "CAP_ALERT_CHANGED";

/** Found by the desk's own comparison or by the API's, the words are the same. */
export const CHANGED: DeskError = {
  items: [],
  kind: "changed",
  status: null,
  title:
    "This warning was changed after you opened it. Read it again before you go on.",
};

/** The API's code for an author approving their own warning while the policy forbids it. */
export const SELF_APPROVAL_REFUSED = "CAP_SELF_APPROVAL_NOT_ALLOWED";

/** The desk refused the page itself, so nothing was sent to the warning service. */
function describeAccount(error: unknown): DeskError | null {
  const code = readCode(error);
  if (code === PAGE_OUT_OF_DATE) {
    return {
      items: ["Write down what you typed, reload the page, then try again."],
      kind: "account",
      status: readStatus(error),
      title: "Not done: this page is older than the last update of the desk.",
    };
  }
  if (code !== ACCOUNT_CHANGED) return null;
  const { signed_in } = (error as { data: { signed_in?: unknown } }).data;
  const name = typeof signed_in === "string" ? signed_in : "another person";
  return {
    items: [
      "Somebody else opened this page. What was typed is still here.",
      `Not ${name}? Keep this page open and tell ${name}. Open the desk in a new tab, choose Not you? at the top and sign in as yourself. Then try again here.`,
      `Are you ${name}? Reload this page before you go on.`,
    ],
    kind: "account",
    status: readStatus(error),
    title: `Not done: ${name} is signed in now.`,
  };
}

const TWO_STEP = {
  "set-up": {
    how: "Sign in to the desk in a new tab. The pages that follow show how to set up two-step sign-in.",
    title: "Not done: your account has no two-step sign-in yet.",
  },
  "sign-in": {
    how: "Sign in to the desk in a new tab, with your authenticator or a recovery code.",
    title: "Not done: your sign-in did not use your authenticator.",
  },
} as const;

/** Two-step sign-in is missing, so nothing was sent to the warning service. */
function describeTwoStep(status: number, text: string): DeskError | null {
  const problem = twoStepProblemIn(text);
  if (!problem) return null;
  const { how, title } = TWO_STEP[problem];
  return {
    items: [how, "Keep this page open, then try again here."],
    kind: "two-step",
    status,
    title,
  };
}

/**
 * True when it is the sign-in that was refused. Reading the page again would then take
 * away what was typed: it brings the other person's page, or the sign-in page.
 */
export function mustKeepPage({ kind }: DeskError): boolean {
  return kind === "account" || kind === "two-step";
}

function readDetail(error: unknown): unknown {
  if (!(error && typeof error === "object" && "data" in error)) return;
  const { data } = error as { data: unknown };
  if (!(data && typeof data === "object")) return;
  const { detail, errors } = data as { detail?: unknown; errors?: unknown };
  // Request validation answers {detail: "Validation error", errors: [...]}.
  // An empty list says nothing, so `detail` is kept then.
  if (Array.isArray(errors) && errors.length > 0) return errors;
  return detail;
}

/** One message has a "; " of its own ("...no colour yet; remove the colour"). */
const BETWEEN_PROBLEMS = /; (?!remove the colour)/u;

function splitList(text: string): string[] {
  return text
    .split(BETWEEN_PROBLEMS)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** How many field problems a refused save lists; the rest repeat the point. */
const MAX_FIELD_PROBLEMS = 5;

function fieldProblems(detail: unknown[]): string[] {
  const lines = detail.map((item) => {
    if (item && typeof item === "object") {
      const { loc, msg } = item as { loc?: unknown; msg?: unknown };
      const where = Array.isArray(loc)
        ? loc.filter((part) => part !== "body").join(" › ")
        : "";
      const text = typeof msg === "string" ? msg : JSON.stringify(item);
      return where ? `${where}: ${text}` : text;
    }
    return String(item);
  });
  return [...new Set(lines)].slice(0, MAX_FIELD_PROBLEMS);
}

/** A refused save (422): the CAP check text, a field list, or a plain line. */
function describeValidation(
  status: number,
  text: string,
  detail: unknown
): DeskError {
  if (text.startsWith(SCHEMA_PREFIX)) {
    return {
      items: splitList(text.slice(SCHEMA_PREFIX.length)),
      kind: "schema",
      status,
      title:
        "Not published: the CAP XML does not follow the official CAP 1.2 schema. Fix the alert and try again.",
    };
  }
  if (text.startsWith(VALIDATION_PREFIX)) {
    return {
      items: checkWords(splitList(text.slice(VALIDATION_PREFIX.length))),
      kind: "validation",
      status,
      title: "The alert did not pass the CAP checks.",
    };
  }
  if (Array.isArray(detail)) {
    return {
      items: fieldProblems(detail),
      kind: "validation",
      status,
      title: "Some values could not be saved.",
    };
  }
  return {
    items: text ? [text] : [],
    kind: "validation",
    status,
    title: "The alert could not be saved as it is.",
  };
}

/** Refused: the policy, a missing two-step sign-in, or a missing permission. */
function describeForbidden(error: unknown, text: string): DeskError {
  const status = 403;
  if (readCode(error) === SELF_APPROVAL_REFUSED) {
    return {
      items: [],
      kind: "not-allowed",
      status,
      title:
        "The approval policy does not let you approve a warning you wrote or edited. Ask a colleague who can approve warnings to approve it.",
    };
  }
  return (
    describeTwoStep(status, text) ?? {
      items: text ? [text] : [],
      kind: "not-allowed",
      status,
      title: "You do not have permission for this action.",
    }
  );
}

export function describeDeskError(error: unknown): DeskError {
  const status = readStatus(error);
  const detail = readDetail(error);
  const text = typeof detail === "string" ? detail : "";
  const account = describeAccount(error);
  if (account) return account;

  if (status === 401) {
    return {
      items: [],
      kind: "session",
      status,
      title:
        readCode(error) === "session_locked"
          ? "The desk was locked, so this was not done. Unlock it, then retry."
          : "Your desk session has ended. Sign in again, then retry.",
    };
  }
  if (status === 403) return describeForbidden(error, text);
  if (status === 422) return describeValidation(status, text, detail);
  if (status === 409 && readCode(error) === ALERT_CHANGED) {
    return { ...CHANGED, status };
  }
  if (status === 409 && text.includes("confirm_imported")) {
    return {
      items: [],
      kind: "imported-confirm",
      status,
      title:
        "This alert was imported. Check it against the source and tick the confirmation before publishing.",
    };
  }
  if (status === 409) {
    return {
      items: text ? [text] : [],
      kind: "state",
      status,
      title: "The alert is no longer in a state that allows this. Reload it.",
    };
  }
  if (status === 404) {
    return {
      items: [],
      kind: "state",
      status,
      title: "This alert no longer exists.",
    };
  }
  return {
    items: text ? [text] : [],
    kind: "unavailable",
    status,
    title:
      "The warning service did not answer. The action may or may not have gone through: reload the alert and check its state before trying again.",
  };
}
