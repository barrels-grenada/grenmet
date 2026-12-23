import { ZodError } from "zod";

const NO_ANSWER = "The server did not answer. Try again in a minute.";

/**
 * Keep the API's validation reason visible for a refusal (4xx), instead of showing only
 * HTTP 400. A server error or a failed connection gets one fixed sentence: the message of
 * the exception can carry an address.
 */
export function hrApiErrorMessage(error: unknown): string {
  // Refused before anything was sent: the form says what to check.
  if (error instanceof ZodError) {
    const field = error.issues[0]?.path.join(" ").replaceAll("_", " ");
    return field
      ? `Nothing was sent. Check the ${field}.`
      : "Nothing was sent. Check the form.";
  }
  const status =
    error && typeof error === "object" && "status" in error
      ? error.status
      : undefined;
  if (typeof status === "number" && status >= 500) return NO_ANSWER;
  if (
    status === undefined &&
    !(
      error &&
      typeof error === "object" &&
      ("data" in error || "detail" in error)
    )
  )
    return NO_ANSWER;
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
        const field =
          "loc" in item && Array.isArray(item.loc)
            ? item.loc
                .filter(
                  (part: unknown) => typeof part === "string" && part !== "body"
                )
                .join(" ")
                .replaceAll("_", " ")
            : "";
        return [`${field ? `${field}: ` : ""}${item.msg}`];
      });
      if (messages.length) return messages.join("; ");
    }
    if (typeof detail === "string") return detail;
  }
  return "Something went wrong";
}
