import type {
  AbsenteeReportPublic,
  ShiftSwapRequestPublic,
  StatusReportPublic,
} from "@barrelsgd/api-client";
import type { FiledForm } from "@/components/filed-forms";
import { ABSENTEE_REASON_LABELS } from "@/lib/absentee-report-state";
import {
  currentShift,
  isStatusShift,
  SHIFT_LABELS,
} from "@/lib/daily-status-state";
import { formatRecordDate } from "@/lib/my-record-format";

/** Names by user id; somebody who is not in it is "a colleague". */
type Names = ReadonlyMap<string, string>;

export function absenceLine(
  report: AbsenteeReportPublic,
  account: string,
  names: Names
): FiledForm {
  const times =
    report.absence_start_time && report.absence_end_time
      ? `${report.absence_start_time} to ${report.absence_end_time}`
      : "Whole shift";
  return {
    ...report,
    details: [
      ...(report.user_id === account
        ? []
        : [`About ${names.get(report.user_id) ?? "a colleague"}`]),
      `${ABSENTEE_REASON_LABELS[report.reason]}. ${times}.`,
    ],
    own: report.submitted_by_user_id === account,
    title: `Absence on ${formatRecordDate(report.report_date)}`,
  };
}

export function exchangeLine(
  exchange: ShiftSwapRequestPublic,
  account: string,
  names: Names
): FiledForm {
  const own = exchange.requesting_user_id === account;
  const other = own
    ? exchange.counterpart_user_id
    : exchange.requesting_user_id;
  const name = names.get(other) ?? "a colleague";
  const source = `${exchange.source_shift_code} on ${formatRecordDate(exchange.source_date)}`;
  const target = `${exchange.target_shift_code} on ${formatRecordDate(exchange.target_date)}`;
  return {
    ...exchange,
    details: [
      own
        ? `Your ${source} for their ${target}`
        : `Their ${source} for your ${target}`,
    ],
    own,
    title: own ? `Exchange with ${name}` : `Request from ${name}`,
  };
}

export function statusLine(
  report: StatusReportPublic,
  account: string
): FiledForm {
  const shift = currentShift(report.shift_code);
  const own = report.submitted_by_user_id === account;
  return {
    ...report,
    details: own ? [] : ["Written by a colleague"],
    own,
    title: `${formatRecordDate(report.report_date)}, ${
      isStatusShift(shift) ? SHIFT_LABELS[shift] : `shift ${shift}`
    }`,
  };
}
