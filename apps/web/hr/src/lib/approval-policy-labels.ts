/** Names for an approval policy, so a screen never shows its raw key. */
const KIND_LABELS: Record<string, string> = {
  LEAVE_REQUEST: "Leave requests",
  SHIFT_SWAP: "Shift exchanges",
  ABSENTEE_REPORT: "Absentee reports",
  STATUS_REPORT: "Daily status reports",
  TIMESHEET: "Timesheets",
  PARKING_PERMIT: "Parking permits",
  PAYROLL_RUN: "Payroll approval",
};

export interface PolicyLabel {
  department: string;
  kind: string;
}

/**
 * A policy key is `hr:<department id>:<request kind>`. The department is named
 * from the organisation's own list; anything unknown gets a plain fallback.
 */
export function describePolicy(
  key: string,
  departments: readonly { id: string; name: string }[]
): PolicyLabel {
  const [prefix, departmentId, kind] = key.split(":");
  const department =
    prefix === "hr"
      ? departments.find((item) => item.id === departmentId)?.name
      : undefined;
  return {
    department: department ?? "Another department",
    kind: (kind && KIND_LABELS[kind]) || "Other requests",
  };
}
