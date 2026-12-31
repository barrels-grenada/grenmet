import type {
  AnswerResult,
  Criterion,
  InspectionDetail,
  OccurrenceState,
  Severity,
} from "@barrelsgd/api-client";
import type { Shown } from "@/lib/inspections/answer";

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

/** For who gets to see only "Fault" of what somebody reported. */
export const WHO_DECIDES =
  "Your role does not show what was reported here, so you cannot decide about it. Whoever started this inspection, or somebody whose role shows it, has to answer this point. If you found something else here, tell them.";

/** The number with its unit, the choice or the text; null for a plain judgement. */
export function valueWords(criterion: Criterion, answer: Shown) {
  return answer.number == null
    ? (answer.choice ?? answer.text)
    : [String(answer.number), criterion.unit].filter(Boolean).join(" ");
}

/** What was answered, in words: the value where the point asks for one. */
export function answerWords(criterion: Criterion, answer: Shown) {
  const judged = RESULT_WORDS[answer.result];
  if (answer.result === "not_applicable" || answer.result === "not_checked") {
    return judged;
  }
  const value = valueWords(criterion, answer);
  if (!value) return judged;
  return answer.result === "fail" ? `${value}, ${judged.toLowerCase()}` : value;
}
