import type { RuleViolationPublic } from "@barrelsgd/api-client";

/** Plain-language titles for roster rule codes (the same wording as the portal's roster screen, #380). */
const RULE_TITLE: Record<string, string> = {
  MAX_CONSECUTIVE_DAYS: "Too many consecutive shifts",
  DAYS_OFF_AFTER_RUN: "Too few days off after a run of shifts",
  MAX_DAILY_HOURS: "Daily hours over limit",
  MAX_WEEKLY_HOURS: "Weekly hours over limit",
  WEEKEND_OFF: "Weekends off not met",
  WEEKDAY_PATTERN: "Weekend shift on a Monday-to-Friday pattern",
  SHORT_NOTICE: "Less than the required notice",
  MIN_REST: "Short rest between shifts",
};

/** One roster rule warning, ready to show. */
export interface RosterWarningLine {
  days: string;
  /** The API's own explanation, such as "6 consecutive shifts; maximum is 5". */
  detail: string;
  person: string;
  title: string;
}

/**
 * Turn the API's violations into lines to list. `names` maps a user id to the
 * name in the department's people list; anyone not in it is "A colleague", so
 * an id is never shown.
 */
export function warningLines(
  violations: readonly RuleViolationPublic[],
  names: ReadonlyMap<string, string>
): RosterWarningLine[] {
  return violations.map((violation) => ({
    detail: violation.detail,
    days:
      violation.end_date === violation.start_date
        ? violation.start_date
        : `${violation.start_date} to ${violation.end_date}`,
    person: names.get(violation.user_id) ?? "A colleague",
    title: RULE_TITLE[violation.code] ?? violation.code,
  }));
}
