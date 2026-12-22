/** The handover list's path: the one page that keeps a draft. Slug characters only. */
export const HANDOVER_LIST_PATH = /^\/[A-Za-z0-9%._~-]+\/log\/handovers$/u;

/** Name of the flash cookie a write route sets after a real form post. */
export const FLASH_COOKIE = "ops_flash";
/** Seconds the flash cookie lives: long enough for the redirect, short enough to never linger. */
export const FLASH_MAX_AGE = 20;

/** The outcome of a no-script form post, worded here so the cookie carries only codes. */
const WORDS: Record<string, string> = {
  ok: "Done.",
  partial:
    "Saved as a draft but could not be opened. Open it from the incident list.",
  invalid: "Check the form and try again.",
  "too-large": "That was too long to send. Shorten it and try again.",
  forbidden: "Your role does not allow this. Ask an administrator for access.",
  "no-log": "There is no ops log to write to yet. Ask an administrator.",
  "not-found": "Organisation not found.",
  conflict:
    "The incident cannot do that now: it may be closed already, or a required checklist item is not done.",
  failed: "That did not go through. Try again.",
};

export const FORM_SUCCESS = {
  entry: "Entry added.",
  incident: "Incident opened.",
  action: "Action recorded.",
  close: "Incident closed.",
  comment: "Update added.",
  subscribe: "You will get the daily summary.",
  unsubscribe: "You stopped the daily summary.",
  follow: "You now follow this category.",
  unfollow: "You stopped following this category.",
};

export type FormKind = keyof typeof FORM_SUCCESS;

export interface Notice {
  good: boolean;
  text: string;
}

/** A page's own wording, by form code then result code. */
export type NoticeWords = Partial<
  Record<string, Partial<Record<string, string>>>
>;

export function noticeFrom(
  result: string | undefined,
  form: string | undefined,
  own: NoticeWords = {}
): Notice | null {
  if (!(result && Object.hasOwn(WORDS, result))) return null;
  if (!(form && Object.hasOwn(FORM_SUCCESS, form))) return null;
  const subject = FORM_SUCCESS[form as FormKind];
  return {
    good: result === "ok",
    text:
      own[form]?.[result] ??
      (result === "ok" ? subject : (WORDS[result] ?? "")),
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
  const [result, form, ...rest] = value.split(".");
  if (rest.length > 0) return null;
  return noticeFrom(result, form, own);
}
