import type {
  OvertimeBandPublic,
  RuleViolationPublic,
} from "@barrelsgd/api-client";
import { ruleViolationPublicSchema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { formatRecordDate } from "@/lib/my-record-format";

const TITLES: Record<string, string> = {
  DAYS_OFF_AFTER_RUN: "Too few days off after a run of shifts",
  MAX_CONSECUTIVE_DAYS: "Too many consecutive shifts",
  MAX_DAILY_HOURS: "Daily hours over limit",
  MAX_WEEKLY_HOURS: "Weekly hours over limit",
  // Retired rule; an older record can still name it.
  MIN_REST: "Short rest between shifts",
  SHORT_NOTICE: "Less than the required notice",
  WEEKDAY_PATTERN: "Weekend shift on a Monday-to-Friday pattern",
  WEEKEND_OFF: "Weekends off not met",
};

/** One line for each roster rule: which rule, when, and the API's own detail. */
export function ruleLines(violations: readonly RuleViolationPublic[]) {
  return [
    ...new Set(
      violations.map(({ code, detail, end_date, start_date }) => {
        const dates =
          end_date === start_date
            ? formatRecordDate(start_date)
            : `${formatRecordDate(start_date)} to ${formatRecordDate(end_date)}`;
        return `${TITLES[code] ?? code}, ${dates}: ${detail}`;
      })
    ),
  ];
}

/**
 * The roster rules named in a refused write, or null for any other failure. The
 * body of an error is not checked by anybody else, so it is parsed here.
 */
export function ruleWarnings(error: unknown): RuleViolationPublic[] | null {
  if (
    !isAuthApiError(error) ||
    error.status !== 409 ||
    error.code !== "ROSTER_RULE_WARNINGS"
  ) {
    return null;
  }
  const { body } = error;
  const parsed = ruleViolationPublicSchema
    .array()
    .safeParse(
      typeof body === "object" && body !== null && "violations" in body
        ? body.violations
        : undefined
    );
  return parsed.success && parsed.data.length > 0 ? parsed.data : null;
}

/** "2 h at 1.5x, 1 h at 2x", or "none". Hours only, never pay. */
export function overtimeWords(
  bands: readonly OvertimeBandPublic[] | undefined
): string {
  return bands && bands.length > 0
    ? bands
        .map(({ hours, rate }) => `${Number(hours)} h at ${Number(rate)}x`)
        .join(", ")
    : "none";
}
