import type { RosterGridPreview } from "@barrelsgd/api-client";
import type { RuleState } from "@/components/rule-reason";

const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

/** How many months back and ahead a roster can be started here. */
const BACK = 3;
const AHEAD = 12;

export interface RosterMonth {
  end: string;
  label: string;
  start: string;
  value: string;
}

/** `YYYY-MM` as its first and last day, or null. */
export function rosterMonth(value: string): RosterMonth | null {
  if (!MONTH.test(value)) {
    return null;
  }
  const start = new Date(`${value}-01T00:00:00Z`);
  const end = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)
  );
  return {
    end: end.toISOString().slice(0, 10),
    label: start.toLocaleDateString("en-GB", {
      month: "long",
      timeZone: "UTC",
      year: "numeric",
    }),
    start: `${value}-01`,
    value,
  };
}

/** The months to choose from around `today` (`YYYY-MM-DD`, Grenada), oldest first. */
export function rosterMonths(today: string): RosterMonth[] {
  const [year = 0, month = 1] = today.split("-").map(Number);
  return Array.from({ length: BACK + 1 + AHEAD }, (_, index) =>
    new Date(Date.UTC(year, month - 1 - BACK + index, 1))
      .toISOString()
      .slice(0, 7)
  ).flatMap((value) => rosterMonth(value) ?? []);
}

/** The month after the one of `today`: what a new roster is usually for. */
export function nextMonth(today: string): string {
  return rosterMonths(today)[BACK + 1]?.value ?? "";
}

/** A roster file holds one line for each person of a department. */
export const ROSTER_FILE_LIMIT_BYTES = 1024 * 1024;
export const ROSTER_FILE_TOO_LARGE =
  "The file is larger than 1 MB. A roster of one month is much smaller. Choose the right file.";

export interface RosterImportState extends RuleState {
  month?: string;
  preview?: RosterGridPreview;
  publish?: boolean;
}
