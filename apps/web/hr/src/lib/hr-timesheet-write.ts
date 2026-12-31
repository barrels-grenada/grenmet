import "server-only";
import type {
  TimesheetEntryInput,
  TimesheetPrefillEntry,
} from "@barrelsgd/api-client";
import {
  hrCreateTimesheet,
  hrCreateTimesheetStatus201Schema,
  hrDeleteDraftTimesheet,
  hrGetTimesheetPrefill,
  hrGetTimesheetPrefillStatus200Schema,
  hrSubmitTimesheet,
  hrSubmitTimesheetStatus200Schema,
} from "@barrelsgd/api-client";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";
import { withRules } from "@/lib/rule-write";
import { monthsOf } from "@/lib/timesheet-shared";

/** The person's own published shifts from `from` to `to` (`GET /hr/timesheets/prefill`, by month). */
export function loadPlannedShifts(
  accessToken: string,
  from: string,
  to: string
): Promise<HrLoad<TimesheetPrefillEntry[]>> {
  return loadHr("hr-timesheet-prefill", accessToken, async (client) => {
    const months = await Promise.all(
      monthsOf(from, to).map(async (period) =>
        hrGetTimesheetPrefillStatus200Schema.parse(
          await hrGetTimesheetPrefill({ client, query: { period } }).unwrap()
        )
      )
    );
    return months
      .flatMap((month) => month.entries)
      .filter(({ entry_date }) => entry_date >= from && entry_date <= to)
      .sort((a, b) => a.entry_date.localeCompare(b.entry_date));
  });
}

export function deleteDraft(
  accessToken: string,
  timesheetId: string
): Promise<WriteOutcome<null>> {
  return sendHr("hr-timesheet-delete", accessToken, async (client) => {
    await hrDeleteDraftTimesheet({
      client,
      path: { timesheet_id: timesheetId },
    }).unwrap();
    return null;
  });
}

/**
 * Save a time sheet and send it, signed. The API has these as two steps; when the
 * second is refused the draft is taken away again, so that nothing is left behind and
 * the form can simply be sent once more. A draft that could not be taken away stays on
 * the list of time sheets.
 */
export async function sendTimesheet(
  accessToken: string,
  sheet: {
    departmentId: string;
    entries: TimesheetEntryInput[];
    from: string;
    ruleReason: string;
    signatureVersion: string;
    to: string;
  }
): Promise<WriteOutcome<{ rules: string[] }>> {
  const created = await sendHr("hr-timesheet-create", accessToken, async (c) =>
    hrCreateTimesheetStatus201Schema.parse(
      await hrCreateTimesheet({
        body: {
          department_id: sheet.departmentId,
          entries: sheet.entries,
          period_end: sheet.to,
          period_start: sheet.from,
        },
        client: c,
      }).unwrap()
    )
  );
  if (!created.ok) {
    return created;
  }
  const { id } = created.value.timesheet;
  const sent = await sendHr("hr-timesheet-submit", accessToken, (client) =>
    withRules(async () => {
      hrSubmitTimesheetStatus200Schema.parse(
        await hrSubmitTimesheet({
          body: {
            mode: "SELF",
            rule_override_reason: sheet.ruleReason || null,
            signature_version: sheet.signatureVersion,
          },
          client,
          path: { timesheet_id: id },
        }).unwrap()
      );
    })
  );
  // The API deletes only a draft, so a time sheet that did arrive is safe here.
  if (!sent.ok || sent.value.rules.length > 0) {
    await deleteDraft(accessToken, id);
  }
  return sent;
}
