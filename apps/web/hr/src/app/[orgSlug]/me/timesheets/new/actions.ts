"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { RuleState } from "@/components/rule-reason";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadPlannedShifts, sendTimesheet } from "@/lib/hr-timesheet-write";
import { isUuid } from "@/lib/leave-request-state";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { keepRules, ruleReasonProblem } from "@/lib/rule-write";
import type { TimesheetLine } from "@/lib/timesheet-shared";
import { checkLines, periodProblem, ROWS_MAX } from "@/lib/timesheet-shared";

const NO_ACCESS = "You cannot send a time sheet in this organisation.";
const UNAVAILABLE =
  "We could not send your time sheet just now. Look at your time sheets first, then try again.";

/** The lines of the form, without the days left out and the lines nobody filled in. */
function readLines(data: FormData): TimesheetLine[] {
  const count = Math.min(Number(formText(data, "rows")) || 0, ROWS_MAX);
  return Array.from({ length: count }, (_, row) => ({
    breakHours: formText(data, `break-${row}`),
    date: formText(data, `date-${row}`),
    out: data.get(`out-${row}`) === "on",
    remarks: formText(data, `remarks-${row}`),
    worked: formText(data, `worked-${row}`),
  }))
    .filter(
      (line) =>
        !line.out &&
        Boolean(line.date || line.worked || line.breakHours || line.remarks)
    )
    .map(({ out: _, ...line }) => line);
}

/**
 * Sign and send the person's own time sheet. The person is the signed-in one, the
 * department is that of their employment and the planned hours come from the published
 * roster, all read again here. A sheet that breaks a roster rule comes back with it.
 */
export async function sendTimesheetAction(
  orgSlug: string,
  previous: RuleState,
  data: FormData
): Promise<RuleState> {
  return keepRules(previous, await checkAndSend(orgSlug, previous, data));
}

async function checkAndSend(
  orgSlug: string,
  previous: RuleState,
  data: FormData
): Promise<RuleState> {
  const opened = await openAction(
    orgSlug,
    "me/timesheets/new",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, organisation } = opened;
  const from = formText(data, "from");
  const to = formText(data, "to");
  const period = periodProblem(from, to);
  if (period) {
    return refused(period);
  }
  const checked = checkLines(readLines(data), { from, to });
  if (!checked.ok) {
    return refused(checked.problem);
  }
  const signatureVersion = formText(data, "signature_version");
  if (!isUuid(signatureVersion) || data.get("sign_consent") !== "on") {
    return refused(
      "Tick the box to sign this time sheet with your saved signature."
    );
  }
  const ruleReason = formText(data, "rule_reason");
  const problem = ruleReasonProblem(ruleReason, previous);
  if (problem) {
    return problem;
  }
  const [employment, planned] = await Promise.all([
    loadMyEmployment(accessToken, organisation.id),
    loadPlannedShifts(accessToken, from, to),
  ]);
  if (!(employment.ok && planned.ok)) {
    const failed =
      (!employment.ok && employment.reason === "unavailable") ||
      (!planned.ok && planned.reason === "unavailable");
    return refused(failed ? UNAVAILABLE : NO_ACCESS);
  }
  const departmentId = employment.employment.department_id;
  if (!departmentId) {
    return refused(
      "Your employment record has no department yet. Ask HR to add one."
    );
  }
  const hours = new Map(
    planned.value.map((entry) => [entry.entry_date, entry.roster_hours])
  );
  const outcome = await sendTimesheet(accessToken, {
    departmentId,
    entries: checked.lines.map((line) => ({
      actual_hours: line.worked,
      break_hours: line.breakHours,
      comments: line.remarks || null,
      entry_date: line.date,
      roster_hours: hours.get(line.date) ?? "0",
    })),
    from,
    ruleReason,
    signatureVersion,
    to,
  });
  if (!outcome.ok) {
    if (outcome.reason === "refused") {
      return refused(outcome.message);
    }
    return refused(
      outcome.reason === "invalid"
        ? "Check the days and hours and try again."
        : UNAVAILABLE
    );
  }
  if (outcome.value.rules.length > 0) {
    return {
      message:
        "Nothing is sent yet. This breaks the roster rules below. You can still send it when you give a reason.",
      rules: outcome.value.rules,
      status: "error",
    };
  }
  revalidatePath(`/${organisation.slug}/me`, "layout");
  redirect(`/${organisation.slug}/me/timesheets?done=sent` as Route);
}
