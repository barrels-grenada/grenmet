import "server-only";
import type {
  AttendanceCorrectionCreate,
  AttendanceSave,
  AttendanceShiftPublic,
  AttendanceWeekPublic,
} from "@barrelsgd/api-client";
import {
  hrGetAttendanceWeek,
  hrGetAttendanceWeekStatus200Schema,
  hrProposeAttendanceCorrection,
  hrProposeAttendanceCorrectionStatus201Schema,
  hrSaveAttendance,
  hrSaveAttendanceStatus200Schema,
  hrSubmitAttendance,
  hrSubmitAttendanceStatus200Schema,
} from "@barrelsgd/api-client";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";
import { withRules } from "@/lib/rule-write";

/**
 * The person's own published shifts and what they recorded, Sunday to Saturday around
 * `day` (`GET /hr/attendance/week` without a department).
 */
export function loadMyWeek(
  accessToken: string,
  day: string
): Promise<HrLoad<AttendanceWeekPublic>> {
  return loadHr("hr-attendance-week", accessToken, async (client) =>
    hrGetAttendanceWeekStatus200Schema.parse(
      await hrGetAttendanceWeek({ client, query: { day } }).unwrap()
    )
  );
}

export function saveAttendance(
  accessToken: string,
  body: AttendanceSave
): Promise<WriteOutcome<AttendanceShiftPublic>> {
  return sendHr("hr-attendance-save", accessToken, async (client) =>
    hrSaveAttendanceStatus200Schema.parse(
      await hrSaveAttendance({ body, client }).unwrap()
    )
  );
}

/** Sends a completed shift to the supervisor. `rules`: nothing was sent, see `withRules`. */
export function submitAttendance(
  accessToken: string,
  attendanceId: string,
  revision: number,
  ruleReason: string
): Promise<WriteOutcome<{ rules: string[] }>> {
  return sendHr("hr-attendance-submit", accessToken, (client) =>
    withRules(async () => {
      hrSubmitAttendanceStatus200Schema.parse(
        await hrSubmitAttendance({
          body: {
            expected_revision: revision,
            rule_override_reason: ruleReason || null,
          },
          client,
          path: { attendance_id: attendanceId },
        }).unwrap()
      );
    })
  );
}

/** Proposes other times for a shift that was sent; the recorded ones stay until it is approved. */
export function proposeCorrection(
  accessToken: string,
  attendanceId: string,
  body: AttendanceCorrectionCreate
): Promise<WriteOutcome<{ rules: string[] }>> {
  return sendHr("hr-attendance-correction", accessToken, (client) =>
    withRules(async () => {
      hrProposeAttendanceCorrectionStatus201Schema.parse(
        await hrProposeAttendanceCorrection({
          body,
          client,
          path: { attendance_id: attendanceId },
        }).unwrap()
      );
    })
  );
}
