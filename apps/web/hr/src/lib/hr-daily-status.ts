import "server-only";
import type {
  PersonnelStatus,
  StatusReportDetails,
  StatusStaffingPublic,
} from "@barrelsgd/api-client";
import {
  hrCreateStatusReportStatus201Schema,
  hrGetStatusStaffingStatus200Schema,
  statusReportCreateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type StatusStaffingLoad =
  | { ok: true; staffing: StatusStaffingPublic }
  /** The API refused with a reason the person can act on (400, 403, 404). Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /** Any other failure. Reported by id only. */
  | { ok: false; reason: "unavailable" };

export type DailyStatusOutcome =
  | { ok: true; details: StatusReportDetails }
  | { ok: false; reason: "refused"; message: string }
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "unavailable" };

export interface DailyStatusFields {
  affectedOperations: boolean;
  affectedOperationsExplanation: string;
  allEquipmentOperational: boolean;
  allPersonnelReportedOnTime: boolean;
  /** From the person's own employment read, never from the form. */
  departmentId: string;
  /** Only people the staffing read returned, each with the status picked. */
  entries: { personnelStatus: PersonnelStatus; userId: string }[];
  equipmentIssueReason: string;
  equipmentRemedyAction: string;
  generalRemarks: string;
  incidentExplanation: string;
  incidentReportsSubmitted: boolean;
  personnelExplanation: string;
  reportDate: string;
  /** The id of the opened form: the API stores one form for each. */
  requestId: string | undefined;
  shiftCode: "M" | "E" | "N";
  /** The saved signature version the person saw and agreed to apply. */
  signatureVersion: string;
}

/** An explanation is sent only with the answer that asks for it. */
function explanationWhen(needed: boolean, explanation: string): string | null {
  return needed ? explanation || null : null;
}

const STAFFING_REFUSED = new Set([400, 403, 404]);
const SUBMIT_REFUSED = new Set([400, 403, 404, 409]);

/**
 * Planned staffing for one department, day and shift
 * (`GET /hr/status-reports/staffing`, `status.report.create`, scoped). It is
 * the roster, not attendance: the person confirms each status on the form.
 */
export async function loadStatusStaffing(
  accessToken: string,
  departmentId: string,
  reportDate: string,
  shiftCode: string
): Promise<StatusStaffingLoad> {
  try {
    const staffing = await authApiFetch(
      getAuthConfig(),
      `/hr/status-reports/staffing?${new URLSearchParams({
        department_id: departmentId,
        report_date: reportDate,
        shift_code: shiftCode,
      })}`,
      {
        parse: (payload: unknown) =>
          hrGetStatusStaffingStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, staffing };
  } catch (error) {
    if (isAuthApiError(error) && STAFFING_REFUSED.has(error.status)) {
      return { ok: false, reason: "refused", message: error.detail };
    }
    // Only the failure goes to Sentry; no names or dates.
    reportError(error, "hr-daily-status-staffing");
    return { ok: false, reason: "unavailable" };
  }
}

/**
 * File the daily status report, submitted straight away
 * (`POST /hr/status-reports`, `as_draft` false). The API checks
 * `status.report.create`, the department scope, that every person on the shift
 * is confirmed, and the saved signature version.
 */
export async function submitDailyStatus(
  accessToken: string,
  fields: DailyStatusFields
): Promise<DailyStatusOutcome> {
  try {
    const parsed = statusReportCreateSchema.safeParse({
      department_id: fields.departmentId,
      report_date: fields.reportDate,
      shift_code: fields.shiftCode,
      entries: fields.entries.map((entry) => ({
        user_id: entry.userId,
        personnel_status: entry.personnelStatus,
      })),
      all_personnel_reported_on_time: fields.allPersonnelReportedOnTime,
      personnel_explanation: explanationWhen(
        !fields.allPersonnelReportedOnTime,
        fields.personnelExplanation
      ),
      affected_operations: fields.affectedOperations,
      affected_operations_explanation: explanationWhen(
        fields.affectedOperations,
        fields.affectedOperationsExplanation
      ),
      all_equipment_operational: fields.allEquipmentOperational,
      equipment_issue_reason: explanationWhen(
        !fields.allEquipmentOperational,
        fields.equipmentIssueReason
      ),
      equipment_remedy_action: explanationWhen(
        !fields.allEquipmentOperational,
        fields.equipmentRemedyAction
      ),
      incident_reports_submitted: fields.incidentReportsSubmitted,
      incident_explanation: explanationWhen(
        !fields.incidentReportsSubmitted,
        fields.incidentExplanation
      ),
      general_remarks: fields.generalRemarks || null,
      co_approver_user_ids: [],
      signature_version: fields.signatureVersion,
      as_draft: false,
    });
    if (!parsed.success) {
      return { ok: false, reason: "invalid" };
    }
    const details = await authApiFetch(
      getAuthConfig(),
      "/hr/status-reports",
      {
        parse: (payload: unknown) =>
          hrCreateStatusReportStatus201Schema.parse(payload),
      },
      {
        accessToken,
        method: "POST",
        body: parsed.data,
        idempotencyKey: fields.requestId,
      }
    );
    return { ok: true, details };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if (SUBMIT_REFUSED.has(error.status)) {
        return { ok: false, reason: "refused", message: error.detail };
      }
    }
    // Only the failure goes to Sentry; answers, remarks and people never do.
    reportError(error, "hr-daily-status");
    return { ok: false, reason: "unavailable" };
  }
}
