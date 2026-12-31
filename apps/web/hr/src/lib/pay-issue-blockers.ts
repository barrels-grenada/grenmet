import type { PayPeriodDetail, PaySummaryPublic } from "@barrelsgd/api-client";
import { isLockedPeriod } from "@/lib/pay-period-shared";

export interface IssueBlocker {
  /** What stops the pay from being issued, in plain words. */
  message: string;
  /** Who can repair it, and where. */
  who: string;
}

const STATUTORY = new Set(["INCOME_TAX", "SOCIAL_INSURANCE"]);

function figureBlockers(summary: PaySummaryPublic): IssueBlocker[] {
  const { employees } = summary;
  const blockers: IssueBlocker[] = summary.blocking_tables.map((code) => ({
    message: `The ${code} table is still provisional.`,
    who: "Someone other than the person who made it, with the pay tables permission, confirms it. Then update the table states here.",
  }));
  const short = employees.filter((row) => row.shortfall_minor > 0).length;
  if (short > 0) {
    blockers.push({
      message: `Deductions are more than gross pay for ${short} ${short === 1 ? "person" : "people"}.`,
      who: "Someone with the pay rates permission corrects the deductions or the pay.",
    });
  }
  const unpriced = employees.reduce(
    (sum, row) => sum + row.unpriced_line_count,
    0
  );
  if (unpriced > 0) {
    blockers.push({
      message: `${unpriced} pay ${unpriced === 1 ? "line has" : "lines have"} no rate.`,
      who: "Someone with the pay rates permission adds the missing basic pay or item rate.",
    });
  }
  const statutory = employees.some((row) =>
    row.deductions.some((line) => STATUTORY.has(line.category))
  );
  if (employees.length > 0 && !statutory) {
    blockers.push({
      message: "No income tax or social insurance was worked out.",
      who: "Set up the pay tables, then work out the hours again while the period is open.",
    });
  }
  return blockers;
}

/**
 * Everything that stops the approval for issue, so that a person sees each reason before
 * they press the button. It repeats the API's own refusals as a help only: the API
 * decides, and knows more (who approved the hours, who made a table).
 */
export function issueBlockers({
  canApprove,
  detail,
  summary,
}: {
  canApprove: boolean;
  detail: Pick<PayPeriodDetail, "period" | "prepared_by_caller">;
  summary: PaySummaryPublic;
}): IssueBlocker[] {
  if (summary.issue_approved_at) {
    return [];
  }
  const blockers: IssueBlocker[] = [];
  if (!isLockedPeriod(detail.period.status)) {
    blockers.push({
      message: "The hours of this period are not approved yet.",
      who:
        detail.period.status === "OPEN"
          ? "The preparer sends the period for approval, then a second person approves it."
          : "A second person with the payroll approval permission approves them.",
    });
  }
  if (detail.prepared_by_caller) {
    blockers.push({
      message: "You prepared this period, so you cannot approve its pay.",
      who: "Another person with the payroll approval permission does it.",
    });
  }
  blockers.push(...figureBlockers(summary));
  if (!canApprove) {
    blockers.push({
      message: "You do not have the payroll approval permission.",
      who: "The owner of this organisation gives it to you or to another person.",
    });
  }
  return blockers;
}
