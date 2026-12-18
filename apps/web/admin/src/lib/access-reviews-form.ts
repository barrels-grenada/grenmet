// Access reviews (ADR-0070): retain or revoke one role assignment with a reason.
// Fixed notice codes only; nothing typed is reflected in an address.

export const REVIEW_DECISIONS = ["RETAIN", "REVOKE"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const REASON_MIN = 5;
export const REASON_MAX = 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isReviewUuid(value: string): boolean {
  return UUID.test(value);
}

export function parseDecision(value: string): ReviewDecision | undefined {
  return REVIEW_DECISIONS.find((decision) => decision === value);
}

export type ReviewFields =
  | { ok: true; decision: ReviewDecision; reason: string }
  | { ok: false; notice: string };

/** Validate the form before any call: a known decision and a 5 to 1000 character reason. */
export function parseReviewFields(formData: FormData): ReviewFields {
  const rawDecision = formData.get("decision");
  const rawReason = formData.get("reason");
  const decision = parseDecision(
    typeof rawDecision === "string" ? rawDecision : ""
  );
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  if (!decision) return { ok: false, notice: "failed" };
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    return { ok: false, notice: "reason-invalid" };
  }
  return { ok: true, decision, reason };
}

export const REVIEW_NOTICES: Record<string, string> = {
  retained: "Access retained. The review is recorded.",
  revoked: "Access revoked. The review is recorded.",
  "reason-invalid": `Give a reason of ${REASON_MIN} to ${REASON_MAX} characters. Nothing was changed.`,
  "review-refused":
    "You cannot decide this review. Another administrator must review your own access, and you need the review permission. Nothing was changed.",
  "not-found":
    "That assignment no longer exists or was already reviewed. Reload the page.",
  failed: "The review was not recorded. Nothing changed. Try again.",
};

export function reviewNoticeFor(code: string | undefined): string | null {
  return code && Object.hasOwn(REVIEW_NOTICES, code)
    ? (REVIEW_NOTICES[code] ?? null)
    : null;
}
