/** Turns an API failure into something a rewards admin page can explain. */

export type FailureKind =
  | "unauthorised"
  | "not-entitled"
  | "forbidden"
  | "not-found"
  | "invalid"
  | "unavailable"
  | "unknown";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function errorStatus(error: unknown): number | undefined {
  if (isRecord(error) && typeof error.status === "number") return error.status;
  return undefined;
}

/** The API's stable `code` for a refusal, when it sends one. */
export function errorCode(error: unknown): string | undefined {
  if (!(isRecord(error) && isRecord(error.data))) return undefined;
  return typeof error.data.code === "string" ? error.data.code : undefined;
}

const VALUE_ERROR_PREFIX = /^Value error, /u;
/** The fixed `detail` of the documented request-validation 422. */
const VALIDATION_FALLBACK = "Validation error";
const MAX_DETAIL = 300;

function clean(text: string): string {
  return text.replace(VALUE_ERROR_PREFIX, "").slice(0, MAX_DETAIL);
}

/** The API's own words for a 4xx: `detail`, else the validation messages. */
export function errorDetail(error: unknown): string | undefined {
  if (!(isRecord(error) && isRecord(error.data))) return undefined;
  const { detail, errors } = error.data;
  const messages = Array.isArray(errors)
    ? errors
        .map((item) => (isRecord(item) ? item.msg : undefined))
        .filter((msg): msg is string => typeof msg === "string")
    : [];
  // The documented validation 422 carries a fixed detail; its messages say why.
  if (detail === VALIDATION_FALLBACK) {
    if (messages.length > 0) return clean(messages.map(clean).join(" "));
    return undefined;
  }
  if (typeof detail === "string" && detail.length > 0) return clean(detail);
  if (messages.length > 0) return clean(messages.map(clean).join(" "));
  return undefined;
}

export function classifyFailure(error: unknown): FailureKind {
  const status = errorStatus(error);
  if (status === 401) return "unauthorised";
  if (status === 403) {
    return errorDetail(error)?.toLowerCase().includes("entitled")
      ? "not-entitled"
      : "forbidden";
  }
  if (status === 404) return "not-found";
  if (status === 400 || status === 409 || status === 422) return "invalid";
  if (status === 503) return "unavailable";
  return "unknown";
}

export const FAILURE_TEXT: Record<FailureKind, string> = {
  forbidden:
    "Your role or this organisation's status doesn't allow that. Only owners and admins can change rewards.",
  "not-entitled":
    "Rewards isn't switched on for this organisation. Ask the Barrels team to enable it.",
  "not-found": "We couldn't find that. It may have been removed.",
  invalid: "That wasn't accepted. Check the details and try again.",
  unauthorised: "Your session has ended. Sign in again.",
  unavailable:
    "This isn't available right now. Please try again in a few minutes.",
  unknown:
    "That didn't work. Try again, or ask the team if it keeps happening.",
};
