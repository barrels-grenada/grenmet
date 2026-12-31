import type { ProductValues } from "@barrelsgd/gms/products";
import { localDateTime } from "@barrelsgd/gms/products";

export type ReportState = "in-force" | "not-yet" | "over";

export const REPORT_STATE_WORDS: Record<ReportState, string> = {
  "in-force": "In force",
  "not-yet": "Not yet in force",
  over: "No longer in force",
};

/**
 * Where an issued product stands. "Not in force" has two sides: a bulletin
 * issued for tomorrow has not begun, and must not read as finished.
 */
export function reportState(
  isCurrent: boolean,
  values: ProductValues,
  now: Date
): ReportState {
  if (isCurrent) return "in-force";
  const starts = localDateTime(values.validFrom ?? values.issuedAt ?? "");
  return starts > now.getTime() ? "not-yet" : "over";
}
