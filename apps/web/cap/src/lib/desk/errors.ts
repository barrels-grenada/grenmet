import { checkWords } from "@/lib/desk/check-words";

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
    | "changed"
    | "imported-confirm"
    | "not-allowed"
    | "schema"
    | "session"
    | "state"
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

/** What the desk's forms call a field, where its API name does not read well. */
const FIELD_LABELS: Record<string, string> = {
  area_desc: "Area description",
  disseminated_at: "Time",
  sender: "Sender identifier",
  url: "Web address",
  web: "Website",
  wmo_oid: "WMO OID",
};

/** `feed_limit` as "Feed limit". Null for a problem of the whole request. */
function fieldLabel(loc: unknown): { label: string; name: string } | null {
  if (!Array.isArray(loc)) return null;
  const sent = loc.filter((part) => part !== "body");
  // The desk writes one info block, so its number would mean nothing.
  const path = sent[0] === "info" ? sent.slice(2) : sent;
  const at = path.findLastIndex((part) => typeof part === "string");
  const name = path[at];
  if (typeof name !== "string") return null;
  const words = name.replaceAll("_", " ");
  const label =
    FIELD_LABELS[name] ?? words.charAt(0).toUpperCase() + words.slice(1);
  // In a list, the number people count: the second office is number 2.
  const index = path.find((part) => typeof part === "number");
  return {
    label: index === undefined ? label : `${label} (number ${index + 1})`,
    name,
  };
}

const PYDANTIC_PREFIX = /^Value error, /u;

/**
 * One problem in words for a person: never the API's name of a field, nor the
 * prefix pydantic adds. A rule of our own (`value_error`) is a full sentence.
 */
function fieldProblem(item: { loc?: unknown; msg: string; type?: unknown }) {
  const text = item.msg.replace(PYDANTIC_PREFIX, "");
  const field = fieldLabel(item.loc);
  if (!field) return text;
  if (text.startsWith(`${field.name} `)) {
    return `${field.label}${text.slice(field.name.length)}`;
  }
  return item.type === "value_error" || text !== item.msg
    ? text
    : `${field.label}: ${text}`;
}

function fieldProblems(detail: unknown[]): string[] {
  const lines = detail.map((item) => {
    if (!(item && typeof item === "object")) return String(item);
    const { loc, msg, type } = item as Record<string, unknown>;
    return typeof msg === "string"
      ? fieldProblem({ loc, msg, type })
      : "A value is not valid.";
  });
  return [...new Set(lines)].slice(0, MAX_FIELD_PROBLEMS);
}

/** What a form's own check found before anything was sent, in the same words. */
export function describeInvalidInput(
  issues: readonly { message: string; path: readonly PropertyKey[] }[]
): DeskError {
  return describeDeskError({
    data: {
      detail: issues.map(({ message, path }) => ({ loc: path, msg: message })),
    },
    status: 422,
  });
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

export function describeDeskError(error: unknown): DeskError {
  const status = readStatus(error);
  const detail = readDetail(error);
  const text = typeof detail === "string" ? detail : "";

  if (status === 401) {
    return {
      items: [],
      kind: "session",
      status,
      title: "Your desk session has ended. Sign in again, then retry.",
    };
  }
  if (status === 403 && readCode(error) === SELF_APPROVAL_REFUSED) {
    return {
      items: [],
      kind: "not-allowed",
      status,
      title:
        "The approval policy does not let you approve a warning you wrote or edited. Ask a colleague who can approve warnings to approve it.",
    };
  }
  if (status === 403) {
    return {
      items: text ? [text] : [],
      kind: "not-allowed",
      status,
      title: "You do not have permission for this action.",
    };
  }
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
