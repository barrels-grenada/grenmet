import "server-only";

import type {
  AbsenteeReportCreate,
  AbsenteeReportListPublic,
  AbsenteeReportPublic,
  ShiftSwapRequestCreate,
  ShiftSwapRequestPublic,
  ShiftSwapRequestsPublic,
  StatusReportCreate,
  StatusReportDetails,
  StatusReportListPublic,
} from "@barrelsgd/api-client";
import {
  hrCreateAbsenteeReport,
  hrCreateAbsenteeReportStatus201Schema,
  hrCreateShiftSwap,
  hrCreateShiftSwapStatus201Schema,
  hrCreateStatusReport,
  hrCreateStatusReportStatus201Schema,
  hrDeleteAbsenteeReport,
  hrDeleteLeaveRequest,
  hrDeleteShiftSwap,
  hrDeleteStatusReport,
  hrGetAbsenteeReports,
  hrGetAbsenteeReportsStatus200Schema,
  hrGetStatusReport,
  hrGetStatusReportStatus200Schema,
  hrGetStatusReports,
  hrGetStatusReportsStatus200Schema,
  hrListMyShiftSwaps,
  hrListMyShiftSwapsStatus200Schema,
  hrSubmitAbsenteeReport,
  hrSubmitAbsenteeReportStatus200Schema,
  hrSubmitShiftSwap,
  hrSubmitShiftSwapStatus200Schema,
  hrSubmitStatusReport,
  hrSubmitStatusReportStatus200Schema,
  hrUpdateAbsenteeReport,
  hrUpdateAbsenteeReportStatus200Schema,
  hrUpdateShiftSwap,
  hrUpdateShiftSwapStatus200Schema,
  hrUpdateStatusReport,
  hrUpdateStatusReportStatus200Schema,
} from "@barrelsgd/api-client";
import type { DraftKind } from "@/lib/filed-form-shared";
import type { FormWrites } from "@/lib/form-save";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";

export const FORMS_PAGE_SIZE = 20;

/** The most the API gives in one answer; absences and exchanges have no read for one. */
const EVERY = 1000;

/**
 * Absences about the person, or that they reported, in one organisation, newest first.
 */
export function loadMyAbsences(
  accessToken: string,
  organisationId: string,
  page: number,
  size = FORMS_PAGE_SIZE
): Promise<HrLoad<AbsenteeReportListPublic>> {
  return loadHr("hr-absences", accessToken, async (client) =>
    hrGetAbsenteeReportsStatus200Schema.parse(
      await hrGetAbsenteeReports({
        client,
        query: { organisation_id: organisationId, page, size },
      }).unwrap()
    )
  );
}

/** Exchanges the person asked for, or was asked for, in one organisation, newest first. */
export function loadMyExchanges(
  accessToken: string,
  organisationId: string,
  page: number,
  size = FORMS_PAGE_SIZE
): Promise<HrLoad<ShiftSwapRequestsPublic>> {
  return loadHr("hr-exchanges", accessToken, async (client) =>
    hrListMyShiftSwapsStatus200Schema.parse(
      await hrListMyShiftSwaps({
        client,
        query: { organisation_id: organisationId, page, size },
      }).unwrap()
    )
  );
}

/** Status reports the person may read in one organisation, always their own, newest first. */
export function loadStatusReports(
  accessToken: string,
  organisationId: string,
  page: number
): Promise<HrLoad<StatusReportListPublic>> {
  return loadHr("hr-status-reports", accessToken, async (client) =>
    hrGetStatusReportsStatus200Schema.parse(
      await hrGetStatusReports({
        client,
        query: { organisation_id: organisationId, page, size: FORMS_PAGE_SIZE },
      }).unwrap()
    )
  );
}

function findIn<T extends { id: string }>(
  load: HrLoad<{ data: T[] }>,
  id: string
): HrLoad<T | null> {
  return load.ok
    ? {
        ok: true,
        value: load.value.data.find((item) => item.id === id) ?? null,
      }
    : load;
}

/** One absence from the person's own list; null when it is not there. */
export async function findAbsence(
  accessToken: string,
  organisationId: string,
  id: string
): Promise<HrLoad<AbsenteeReportPublic | null>> {
  return findIn(
    await loadMyAbsences(accessToken, organisationId, 1, EVERY),
    id
  );
}

/** One exchange from the person's own list; null when it is not there. */
export async function findExchange(
  accessToken: string,
  organisationId: string,
  id: string
): Promise<HrLoad<ShiftSwapRequestPublic | null>> {
  return findIn(
    await loadMyExchanges(accessToken, organisationId, 1, EVERY),
    id
  );
}

/** One status report with the people on it. */
export function loadStatusReport(
  accessToken: string,
  id: string
): Promise<HrLoad<StatusReportDetails>> {
  return loadHr("hr-status-report", accessToken, async (client) =>
    hrGetStatusReportStatus200Schema.parse(
      await hrGetStatusReport({ client, path: { report_id: id } }).unwrap()
    )
  );
}

/** `id` is empty for a new one, which is only created. */
export function absenceWrites(
  accessToken: string,
  id: string
): FormWrites<AbsenteeReportCreate> {
  const path = { absentee_report_id: id };
  return {
    create: (body) =>
      sendHr("hr-absence-create", accessToken, async (client) =>
        hrCreateAbsenteeReportStatus201Schema.parse(
          await hrCreateAbsenteeReport({ body, client }).unwrap()
        )
      ),
    submit: (body) =>
      sendHr("hr-absence-submit", accessToken, async (client) =>
        hrSubmitAbsenteeReportStatus200Schema.parse(
          await hrSubmitAbsenteeReport({ body, client, path }).unwrap()
        )
      ),
    update: (body) =>
      sendHr("hr-absence-update", accessToken, async (client) =>
        hrUpdateAbsenteeReportStatus200Schema.parse(
          await hrUpdateAbsenteeReport({ body, client, path }).unwrap()
        )
      ),
  };
}

export function exchangeWrites(
  accessToken: string,
  id: string
): FormWrites<ShiftSwapRequestCreate> {
  const path = { shift_swap_id: id };
  return {
    create: (body) =>
      sendHr("hr-exchange-create", accessToken, async (client) =>
        hrCreateShiftSwapStatus201Schema.parse(
          await hrCreateShiftSwap({ body, client }).unwrap()
        )
      ),
    submit: (body) =>
      sendHr("hr-exchange-submit", accessToken, async (client) =>
        hrSubmitShiftSwapStatus200Schema.parse(
          await hrSubmitShiftSwap({ body, client, path }).unwrap()
        )
      ),
    update: (body) =>
      sendHr("hr-exchange-update", accessToken, async (client) =>
        hrUpdateShiftSwapStatus200Schema.parse(
          await hrUpdateShiftSwap({ body, client, path }).unwrap()
        )
      ),
  };
}

export function statusWrites(
  accessToken: string,
  id: string
): FormWrites<StatusReportCreate> {
  const path = { report_id: id };
  return {
    create: (body) =>
      sendHr(
        "hr-status-create",
        accessToken,
        async (client) =>
          hrCreateStatusReportStatus201Schema.parse(
            await hrCreateStatusReport({ body, client }).unwrap()
          ).report
      ),
    submit: (body) =>
      sendHr("hr-status-submit", accessToken, async (client) =>
        hrSubmitStatusReportStatus200Schema.parse(
          await hrSubmitStatusReport({ body, client, path }).unwrap()
        )
      ),
    update: (body) =>
      sendHr("hr-status-update", accessToken, async (client) =>
        hrUpdateStatusReportStatus200Schema.parse(
          await hrUpdateStatusReport({ body, client, path }).unwrap()
        )
      ),
  };
}

/** Deletes an own draft. The API refuses anything that was ever sent. */
export function deleteDraft(
  accessToken: string,
  kind: DraftKind,
  id: string
): Promise<WriteOutcome<null>> {
  return sendHr(`hr-draft-delete-${kind}`, accessToken, async (client) => {
    switch (kind) {
      case "absentee":
        await hrDeleteAbsenteeReport({
          client,
          path: { absentee_report_id: id },
        }).unwrap();
        break;
      case "leave":
        await hrDeleteLeaveRequest({
          client,
          path: { leave_request_id: id },
        }).unwrap();
        break;
      case "shift-exchange":
        await hrDeleteShiftSwap({
          client,
          path: { shift_swap_id: id },
        }).unwrap();
        break;
      default:
        await hrDeleteStatusReport({
          client,
          path: { report_id: id },
        }).unwrap();
    }
    return null;
  });
}
