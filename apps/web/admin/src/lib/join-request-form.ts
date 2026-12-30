/** Validation and fixed notice codes for answering requests to join. */

const REQUEST_ID = /^jreq_[a-f0-9]{8,64}$/u;

export interface JoinAnswer {
  accept: boolean;
  id: string;
}

export function parseJoinAnswer(data: FormData): JoinAnswer | null {
  const id = data.get("request_id");
  const answer = data.get("answer");
  if (typeof id !== "string" || !REQUEST_ID.test(id)) return null;
  if (answer !== "accept" && answer !== "decline") return null;
  return { accept: answer === "accept", id };
}

export const JOIN_NOTICES = {
  "join-accepted": {
    tone: "ok",
    text: "Accepted. They are a member now and get an email.",
  },
  "join-declined": { tone: "ok", text: "Declined. The answer was recorded." },
  "join-invalid": {
    tone: "problem",
    text: "That answer was not accepted. Nothing was changed.",
  },
  "join-closed": {
    tone: "problem",
    text: "Nothing was changed: the request was already answered or taken back.",
  },
  "join-suspended": {
    tone: "problem",
    text: "Nothing was changed: the organisation is suspended. Reactivate it first, or decline.",
  },
  "join-mfa": {
    tone: "problem",
    text: "Accepting needs two-step verification. Set up an authenticator app in your account security, then sign in with it and try again.",
  },
  "join-forbidden": {
    tone: "problem",
    text: "The API refused this answer. Nothing was changed.",
  },
  "join-throttled": {
    tone: "problem",
    text: "Too many attempts. Wait a minute and try again.",
  },
  "join-failed": {
    tone: "problem",
    text: "The answer could not be saved. Nothing was changed.",
  },
} as const;

export type JoinNoticeCode = keyof typeof JOIN_NOTICES;

export function joinNoticeFor(
  code: string | undefined
): (typeof JOIN_NOTICES)[JoinNoticeCode] | undefined {
  return code && Object.hasOwn(JOIN_NOTICES, code)
    ? JOIN_NOTICES[code as JoinNoticeCode]
    : undefined;
}

/** Map an API failure to a notice; `known` is false when it should be reported. */
export function joinNoticeForError(
  status: number,
  detail: string
): { code: JoinNoticeCode; known: boolean } {
  if (status === 403) {
    if (detail.includes("superuser_mfa_required")) {
      return { code: "join-mfa", known: true };
    }
    if (detail.includes("suspended")) {
      return { code: "join-suspended", known: true };
    }
    return { code: "join-forbidden", known: false };
  }
  if (status === 404 || status === 409) {
    return { code: "join-closed", known: true };
  }
  if (status === 422) return { code: "join-invalid", known: true };
  if (status === 429) return { code: "join-throttled", known: true };
  return { code: "join-failed", known: false };
}
