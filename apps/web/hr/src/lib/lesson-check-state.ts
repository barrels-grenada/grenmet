import type { CheckedAnswers, CourseFileReport } from "@barrelsgd/api-client";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

export interface CheckState extends SetupFormState {
  /** What was right, with the answers; only after every question is answered. */
  checked?: CheckedAnswers;
  /** What was chosen, by question: with scripts off the page is drawn again. */
  chosen?: Record<string, number>;
}

export interface CourseFileState extends SetupFormState {
  newTitles?: boolean;
  report?: CourseFileReport;
}

export const CHECK_IDLE: CheckState = SETUP_FORM_IDLE;
export const COURSE_FILE_IDLE: CourseFileState = SETUP_FORM_IDLE;
export const COURSE_FILE_LIMIT_BYTES = 2_000_000;
export const COURSE_FILE_TOO_LARGE =
  "That file is too large. The limit is 2 MB.";

/** A question's name in the form, so that its id cannot meet another field's. */
export const ANSWER_PREFIX = "answer:";

export interface CourseEditState extends SetupFormState {
  attempt?: {
    account: string;
    fields: Record<string, string>;
    members: string[];
  };
}

export interface RecordLevelState extends SetupFormState {
  submissionId?: string;
}
