import type { PersonnelStatus } from "@barrelsgd/api-client";
import { personnelStatusSchema } from "@barrelsgd/api-client";
import { isIsoDate } from "@/lib/absentee-report-state";
import type { MyShifts } from "@/lib/my-shifts";
import { addDays } from "@/lib/roster-format";
import type { SentFields } from "@/lib/sent-fields";

export interface DailyStatusState {
  message: string;
  /** What a refused report sent, so the page shows it again. */
  sent?: SentFields;
  status: "idle" | "done" | "error";
}

export const DAILY_STATUS_IDLE: DailyStatusState = {
  message: "",
  status: "idle",
};

/** The roster shifts a daily status report covers: morning, evening, night. */
export const STATUS_SHIFTS = ["M", "E", "N"] as const;
export type StatusShift = (typeof STATUS_SHIFTS)[number];

export const STATUS_TEXT_MAX_LENGTH = 1000;
export const STATUS_REMARKS_MAX_LENGTH = 2000;

export const PERSONNEL_STATUSES: readonly PersonnelStatus[] =
  personnelStatusSchema.options;

export const PERSONNEL_STATUS_LABELS: Record<PersonnelStatus, string> = {
  UNCONFIRMED: "Not confirmed yet",
  PRESENT: "Present",
  ABSENT: "Absent",
  LATE: "Late",
  ON_LEAVE: "On leave",
  EXCUSED: "Excused",
};

export function isStatusShift(value: string): value is StatusShift {
  return (STATUS_SHIFTS as readonly string[]).includes(value);
}

/** Checks the day and shift the person picks before the roster is read. */
export function checkStatusPick(date: string, shift: string): string | null {
  if (!isIsoDate(date)) {
    return "Enter the report day as a real calendar day.";
  }
  if (!isStatusShift(shift)) {
    return "Choose the shift: M, E or N.";
  }
  return null;
}

/** A night shift is reported in the morning; later the day's own shift counts. */
const MORNING_ENDS = 10;

/**
 * The day and shift the report most likely is about: the person's own on the
 * published roster. The shift is empty when the roster names none of the three.
 */
export function likelyReport(
  shifts: MyShifts | null,
  today: string,
  hour: number
): { date: string; shift: StatusShift | "" } {
  const yesterday = addDays(today, -1);
  if (hour < MORNING_ENDS && shifts?.byDay[yesterday] === "N") {
    return { date: yesterday, shift: "N" };
  }
  const own = shifts?.byDay[today] ?? "";
  return { date: today, shift: isStatusShift(own) ? own : "" };
}

export interface DailyStatusAnswers {
  affectedOperations: string;
  affectedOperationsExplanation: string;
  allEquipmentOperational: string;
  allPersonnelReportedOnTime: string;
  equipmentIssueReason: string;
  equipmentRemedyAction: string;
  incidentExplanation: string;
  incidentReportsSubmitted: string;
  personnelExplanation: string;
}

/**
 * The paper form's rules before sending: every question answered, and the
 * explanation that goes with a "No" (or, for affected operations, a "Yes").
 * Whether the person may report for this department is the API's call.
 */
export function checkDailyStatusAnswers(
  answers: DailyStatusAnswers
): string | null {
  const yesNo = [
    answers.allPersonnelReportedOnTime,
    answers.affectedOperations,
    answers.allEquipmentOperational,
    answers.incidentReportsSubmitted,
  ];
  if (yesNo.some((answer) => answer !== "Yes" && answer !== "No")) {
    return "Answer every question with Yes or No.";
  }
  if (
    answers.allPersonnelReportedOnTime === "No" &&
    !answers.personnelExplanation
  ) {
    return "Explain which personnel did not report on time.";
  }
  if (
    answers.affectedOperations === "Yes" &&
    !answers.affectedOperationsExplanation
  ) {
    return "Explain how operations were affected.";
  }
  if (
    answers.allEquipmentOperational === "No" &&
    !(answers.equipmentIssueReason && answers.equipmentRemedyAction)
  ) {
    return "Record the equipment issue and the remedy or action pending.";
  }
  if (
    answers.incidentReportsSubmitted === "No" &&
    !answers.incidentExplanation
  ) {
    return "Explain why incident reports are outstanding.";
  }
  return null;
}
