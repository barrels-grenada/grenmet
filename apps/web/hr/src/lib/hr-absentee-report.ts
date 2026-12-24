import "server-only";
import type {
  AbsenceReason,
  AbsenteeReportPublic,
} from "@barrelsgd/api-client";
import {
  absenteeReportCreateSchema,
  hrCreateAbsenteeReportStatus201Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type AbsenteeReportOutcome =
  | { ok: true; report: AbsenteeReportPublic }
  /** The API refused with a reason the person can act on (400, 403, 404, 409). Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /** The API rejected the values (422). */
  | { ok: false; reason: "invalid" }
  /** Any other failure. Reported without the person's details. */
  | { ok: false; reason: "unavailable" };

export interface AbsenteeReportFields {
  contactAttempted: boolean;
  contactMethod: string;
  /** From the person's own employment read, never from the form. */
  departmentId: string;
  endTime: string;
  expectedShiftCode: string;
  notes: string;
  reason: AbsenceReason;
  reportDate: string;
  /** The id of the opened form: the API stores one form for each. */
  requestId: string | undefined;
  /** The saved signature version the person saw and agreed to apply. */
  signatureVersion: string;
  startTime: string;
  /** The signed-in person: a report from this screen is always their own. */
  userId: string;
}

const REFUSED = new Set([400, 403, 404, 409]);

/**
 * File the signed-in person's own absentee report (`POST /hr/absentee-reports`,
 * submitted straight away, not a draft). The API checks `absentee.report.create`,
 * that the department is the person's live one, that some reasons carry a note,
 * and the saved signature version they agreed to apply.
 */
export async function submitAbsenteeReport(
  accessToken: string,
  fields: AbsenteeReportFields
): Promise<AbsenteeReportOutcome> {
  try {
    const parsed = absenteeReportCreateSchema.safeParse({
      user_id: fields.userId,
      department_id: fields.departmentId,
      report_date: fields.reportDate,
      reason: fields.reason,
      notes: fields.notes || null,
      expected_shift_code: fields.expectedShiftCode || null,
      absence_start_time: fields.startTime || null,
      absence_end_time: fields.endTime || null,
      contact_attempted: fields.contactAttempted,
      contact_method: fields.contactAttempted
        ? fields.contactMethod || null
        : null,
      signature_version: fields.signatureVersion,
      as_draft: false,
    });
    if (!parsed.success) {
      return { ok: false, reason: "invalid" };
    }
    const report = await authApiFetch(
      getAuthConfig(),
      "/hr/absentee-reports",
      {
        parse: (payload: unknown) =>
          hrCreateAbsenteeReportStatus201Schema.parse(payload),
      },
      {
        accessToken,
        method: "POST",
        body: parsed.data,
        idempotencyKey: fields.requestId,
      }
    );
    return { ok: true, report };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if (REFUSED.has(error.status)) {
        return { ok: false, reason: "refused", message: error.detail };
      }
    }
    // Only the failure goes to Sentry; dates, reason, note and people never do.
    reportError(error, "hr-absentee-report");
    return { ok: false, reason: "unavailable" };
  }
}
