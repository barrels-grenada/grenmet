import "server-only";
import type {
  AttendanceReviewPublic,
  RuleViolationPublic,
  TimesheetSummaryByShift,
  WorkflowInboxItem,
} from "@barrelsgd/api-client";
import {
  hrCheckShiftSwapRules,
  hrCheckShiftSwapRulesStatus200Schema,
  hrGetAttendanceReview,
  hrGetAttendanceReviewStatus200Schema,
  hrGetInbox,
  hrGetInboxStatus200Schema,
  hrGetTimesheetSummary,
  hrGetTimesheetSummaryStatus200Schema,
  hrTakeAction,
  hrTakeActionStatus200Schema,
} from "@barrelsgd/api-client";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";
import { ruleLines, ruleWarnings } from "@/lib/roster-rule-words";

/**
 * Everything that waits for the signed-in person in one organisation
 * (`GET /hr/workflows/instances/inbox`). The inbox spans every organisation, so
 * it is narrowed here to requests the API placed in this organisation; one with
 * no organisation is left out, never shown. Oldest first.
 */
export function loadApprovals(
  accessToken: string,
  organisationId: string
): Promise<HrLoad<WorkflowInboxItem[]>> {
  return loadHr("hr-approvals", accessToken, async (client) => {
    const inbox = hrGetInboxStatus200Schema.parse(
      await hrGetInbox({ client }).unwrap()
    );
    return inbox.data
      .filter((item) => item.organisation_id === organisationId)
      .sort((a, b) =>
        (a.submitted_at ?? "9999").localeCompare(b.submitted_at ?? "9999")
      );
  });
}

/** The one request, and the step of it when a person has more than one. */
export function findApproval(
  items: readonly WorkflowInboxItem[],
  instanceId: string,
  stepId?: string
): WorkflowInboxItem | undefined {
  return items.find(
    (item) =>
      item.instance_id === instanceId && (!stepId || item.step_id === stepId)
  );
}

export type Decision = "APPROVE" | "REJECT" | "RETURN";

/**
 * Decide one request (`POST /hr/workflows/instances/{id}/actions`). The step is the
 * one the inbox returned for this person, and the API checks that they may act on it.
 * When the approval breaks roster rules the API saves nothing and names them: `rules`
 * then holds one line each, and the same decision with `ruleReason` goes through.
 */
export function decide(
  accessToken: string,
  item: Pick<WorkflowInboxItem, "instance_id" | "step_id">,
  decision: { action: Decision; note?: string; ruleReason?: string }
): Promise<WriteOutcome<{ rules: string[] }>> {
  // The report of a failure carries no name, date or note.
  return sendHr("hr-approval-decision", accessToken, async (client) => {
    try {
      hrTakeActionStatus200Schema.parse(
        await hrTakeAction({
          body: {
            action: decision.action,
            comments: decision.note || null,
            rule_override_reason: decision.ruleReason || null,
            step_id: item.step_id ?? null,
          },
          client,
          path: { instance_id: item.instance_id },
        }).unwrap()
      );
      return { rules: [] };
    } catch (error) {
      const warnings = ruleWarnings(error);
      if (warnings) {
        return { rules: ruleLines(warnings) };
      }
      throw error;
    }
  });
}

export type ApprovalDetails =
  | { kind: "attendance"; load: HrLoad<AttendanceReviewPublic> }
  | { kind: "exchange"; load: HrLoad<RuleViolationPublic[]> }
  | { kind: "timesheet"; load: HrLoad<TimesheetSummaryByShift> };

/** What there is to read before deciding, or null when the request says it all. */
export async function loadApprovalDetails(
  accessToken: string,
  item: Pick<WorkflowInboxItem, "entity_id" | "entity_type">
): Promise<ApprovalDetails | null> {
  switch (item.entity_type) {
    case "attendance":
    case "attendance_correction":
      return {
        kind: "attendance",
        load: await loadHr("hr-approval-attendance", accessToken, async (c) =>
          hrGetAttendanceReviewStatus200Schema.parse(
            await hrGetAttendanceReview({
              client: c,
              query:
                item.entity_type === "attendance"
                  ? { attendance_id: item.entity_id }
                  : { correction_id: item.entity_id },
            }).unwrap()
          )
        ),
      };
    case "shift_swap":
      return {
        kind: "exchange",
        load: await loadHr(
          "hr-approval-exchange",
          accessToken,
          async (c) =>
            hrCheckShiftSwapRulesStatus200Schema.parse(
              await hrCheckShiftSwapRules({
                client: c,
                path: { shift_swap_id: item.entity_id },
              }).unwrap()
            ).violations
        ),
      };
    case "timesheet":
      return {
        kind: "timesheet",
        load: await loadHr("hr-approval-timesheet", accessToken, async (c) =>
          hrGetTimesheetSummaryStatus200Schema.parse(
            await hrGetTimesheetSummary({
              client: c,
              path: { timesheet_id: item.entity_id },
            }).unwrap()
          )
        ),
      };
    default:
      return null;
  }
}
