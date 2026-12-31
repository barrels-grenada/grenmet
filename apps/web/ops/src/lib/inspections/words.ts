import type {
  AnswerResult,
  Criterion,
  InspectionDetail,
  OccurrenceState,
  Severity,
} from "@barrelsgd/api-client";

export const STATE_WORDS: Record<OccurrenceState, string> = {
  done: "Done",
  due: "Due now",
  late: "Late",
  missed: "Missed",
  under_way: "Under way",
  upcoming: "Later today",
};

export const RESULT_WORDS: Record<AnswerResult, string> = {
  fail: "Fault",
  not_applicable: "Does not apply here",
  not_checked: "Not checked",
  pass: "In order",
};

export const SEVERITY_WORDS: Record<Severity, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

export const KIND_WORDS: Record<Criterion["kind"], string> = {
  choice: "Choose one of your own answers",
  number: "A number",
  pass_fail: "In order, or a fault",
  text: "Words",
};

export const EVIDENCE_WORDS = {
  always: "Always",
  never: "Not needed",
  on_fail: "With a fault",
} as const;

/** What a fault is called when nobody named it. */
export const faultOf = (label: string) => `Fault: ${label}`.slice(0, 200);

/**
 * Whether FastAPI leaves the place, notes and photos out for this person: the
 * inspection is about somebody's work, and they neither started it nor may read
 * such inspections.
 */
export function isWithheld(
  inspection: Pick<InspectionDetail, "started_by" | "subject">,
  userId: string,
  readsPersons: boolean
): boolean {
  return (
    inspection.subject?.kind === "person_work" &&
    !readsPersons &&
    inspection.started_by !== userId
  );
}
