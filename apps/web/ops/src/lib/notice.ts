/** The outcome of a no-script form post, worded here so the address carries only codes. */
const WORDS: Record<string, string> = {
  ok: "Done.",
  partial:
    "Saved as a draft but could not be opened. Open it from the incident list.",
  invalid: "Check the form and try again.",
  forbidden: "Your role does not allow this. Ask an administrator for access.",
  "no-log": "There is no ops log to write to yet. Ask an administrator.",
  "not-found": "Organisation not found.",
  failed: "That did not go through. Try again.",
};

export interface Notice {
  good: boolean;
  text: string;
}

export function noticeFrom(
  result: string | undefined,
  form: string | undefined
): Notice | null {
  if (!(result && Object.hasOwn(WORDS, result))) return null;
  if (form !== "entry" && form !== "incident") return null;
  const subject = form === "entry" ? "Entry added." : "Incident opened.";
  return {
    good: result === "ok",
    text: result === "ok" ? subject : (WORDS[result] ?? ""),
  };
}
