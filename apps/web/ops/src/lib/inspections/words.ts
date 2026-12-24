import type { AnswerResult, OccurrenceState } from "@barrelsgd/api-client";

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
