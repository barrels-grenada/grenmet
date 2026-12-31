import type {
  PersonnelStatus,
  StatusReportEntryPublic,
  StatusStaffingEntry,
} from "@barrelsgd/api-client";
import { personnelStatusSchema } from "@barrelsgd/api-client";
import { isIsoDate } from "@/lib/absentee-report-state";
import { localField } from "@/lib/grenada-week";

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

export const SHIFT_LABELS: Record<StatusShift, string> = {
  M: "Morning (M)",
  E: "Evening (E)",
  N: "Night (N)",
};

/** Older reports named the morning and the evening AM and PM. */
export function currentShift(code: string): string {
  return { AM: "M", PM: "E" }[code] ?? code;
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

export const STATUS_NOTES_MAX_LENGTH = 500;

/** One person on the report, with what is filled in for them. */
export interface StatusPerson {
  arrival: string;
  departure: string;
  name: string;
  notes: string;
  /** Not on the published roster of this shift, so they can be taken off the report. */
  offRoster: boolean;
  status: PersonnelStatus;
  userId: string;
}

/** The answer that takes somebody who is not rostered off the report. */
export const NOT_ON_SHIFT = "NOT_ON_SHIFT";

/** The Grenada time of day of a moment, or an empty field. */
function clock(moment: string | null | undefined): string {
  return localField(moment).slice(11);
}

/**
 * Who the report lists: everybody on the published roster of the shift, and whoever the
 * saved report already names. What was saved wins over the roster. `saved` is only given
 * when the saved report is for the same day and shift.
 */
export function statusPeople(
  roster: readonly StatusStaffingEntry[],
  saved: readonly StatusReportEntryPublic[]
): StatusPerson[] {
  const known = new Map(saved.map((entry) => [entry.user_id, entry]));
  const people = roster.map((entry): StatusPerson => {
    const earlier = known.get(entry.user_id);
    known.delete(entry.user_id);
    return earlier
      ? savedPerson(earlier, entry.employee_name, false)
      : {
          arrival: clock(entry.arrived_at),
          departure: clock(entry.departed_at),
          name: entry.employee_name,
          notes: "",
          offRoster: false,
          status: entry.personnel_status,
          userId: entry.user_id,
        };
  });
  return [
    ...people,
    ...[...known.values()].map((entry) =>
      savedPerson(entry, entry.employee_name ?? "A colleague", true)
    ),
  ];
}

function savedPerson(
  entry: StatusReportEntryPublic,
  name: string,
  offRoster: boolean
): StatusPerson {
  return {
    arrival: entry.arrival_time ?? "",
    departure: entry.departure_time ?? "",
    name,
    notes: entry.notes ?? "",
    offRoster,
    status: entry.personnel_status,
    userId: entry.user_id,
  };
}
