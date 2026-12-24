import type { CheckedAnswers, CourseFileReport } from "@barrelsgd/api-client";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

export interface CheckState extends SetupFormState {
  /** What was right, with the answers; only after every question is answered. */
  checked?: CheckedAnswers;
}

export interface CourseFileState extends SetupFormState {
  report?: CourseFileReport;
}

export const CHECK_IDLE: CheckState = SETUP_FORM_IDLE;
export const COURSE_FILE_IDLE: CourseFileState = SETUP_FORM_IDLE;

/** A question's name in the form, so that its id cannot meet another field's. */
export const ANSWER_PREFIX = "answer:";
