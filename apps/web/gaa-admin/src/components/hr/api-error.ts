import type { FieldLabels } from "@barrelsgd/ui/lib/field-label";
import { fieldLabel } from "@barrelsgd/ui/lib/field-label";
import { notSentMessage } from "@barrelsgd/ui/lib/not-sent";
import { ZodError } from "zod";

// After a change nobody knows whether it was stored, and a second press can store it twice.
const NO_ANSWER =
  "The server did not answer. Check whether it was saved before you try again.";
const NO_ANSWER_TO_A_READING =
  "The server did not answer. Try again in a minute.";

/** An API from before this release still puts it in front of its own sentences. */
const PYDANTIC_PREFIX = /^Value error, /u;

/** The error of a call that only reads, such as a PDF, says so itself. */
function isReading(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "reading" in error &&
      error.reading === true
  );
}

/**
 * Keep the API's validation reason visible for a refusal (4xx), instead of showing only
 * HTTP 400. A server error or a failed connection gets one fixed sentence: the message of
 * the exception can carry an address. After a change it says to check first; `reading` is
 * for a call that changes nothing. `labels` are the form's own names of its fields.
 */
export function hrApiErrorMessage(
  error: unknown,
  {
    labels,
    reading = isReading(error),
  }: { labels?: FieldLabels; reading?: boolean } = {}
): string {
  const noAnswer = reading ? NO_ANSWER_TO_A_READING : NO_ANSWER;
  // A press without a signal never left, and it says so itself.
  const notSent = notSentMessage(error);
  if (notSent) return notSent;
  // Refused before anything was sent: the form says what to check.
  if (error instanceof ZodError) {
    const field = fieldLabel(error.issues[0]?.path, labels);
    return field
      ? `Nothing was sent. Check this field: ${field.label}.`
      : "Nothing was sent. Check the form.";
  }
  const status =
    error && typeof error === "object" && "status" in error
      ? error.status
      : undefined;
  if (typeof status === "number" && status >= 500) return noAnswer;
  if (
    status === undefined &&
    !(
      error &&
      typeof error === "object" &&
      ("data" in error || "detail" in error)
    )
  )
    return noAnswer;
  if (error && typeof error === "object") {
    const data = "data" in error ? error.data : undefined;
    let detail: unknown;
    if (data && typeof data === "object" && "detail" in data)
      detail = data.detail;
    else if ("detail" in error) detail = error.detail;
    const envelope = data && typeof data === "object" ? data : error;
    const errors =
      "errors" in envelope && Array.isArray(envelope.errors)
        ? envelope.errors
        : detail;
    if (Array.isArray(errors)) {
      const messages = errors.flatMap((item: unknown) => {
        if (
          !(
            item &&
            typeof item === "object" &&
            "msg" in item &&
            typeof item.msg === "string"
          )
        )
          return [];
        const field = fieldLabel("loc" in item ? item.loc : null, labels);
        const text = item.msg.replace(PYDANTIC_PREFIX, "");
        return [field ? `${field.label}: ${text}` : text];
      });
      if (messages.length) return messages.join("; ");
    }
    if (typeof detail === "string") return detail;
  }
  return "Something went wrong";
}
