import type { StaffRecord, StaffSetup } from "@barrelsgd/api-client";
import { CircleAlert } from "lucide-react";

const WHITESPACE = /\s/u;
const DAY_MS = 86_400_000;
const SHORT_DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

interface StaffStatus {
  detail?: string;
  kind: "attention" | "state";
  label: string;
  short: string;
}

type HrDetails = Pick<
  StaffSetup,
  "employee_number" | "employment_type" | "start_date"
>;

export type StaffStatusMember = HrDetails &
  Pick<
    StaffSetup,
    | "account_active"
    | "department_id"
    | "email_verified"
    | "employment_ready"
    | "grade_id"
    | "name"
    | "probation_completed_date"
    | "probation_end_date"
    | "registration_pending"
    | "status"
  > &
  Pick<StaffRecord, "employment_status">;

function attention(label: string, short: string, detail?: string): StaffStatus {
  return { kind: "attention", label, short, detail };
}

function state(label: string, short: string): StaffStatus {
  return { kind: "state", label, short };
}

export function hasHrDetails(member: HrDetails): boolean {
  return Boolean(
    member.employee_number?.trim() &&
      member.employment_type &&
      member.start_date
  );
}

/**
 * Whether the person's employment here is over or not active. A list has no employment
 * status: there it is a complete record that is a draft again.
 */
export function employmentNotActive(
  member: HrDetails &
    Pick<StaffSetup, "status"> &
    Partial<Pick<StaffRecord, "employment_status">>
): boolean {
  return member.employment_status
    ? member.employment_status !== "ACTIVE"
    : member.status === "draft" && hasHrDetails(member);
}

/** One status, in priority order. The date is the server's UTC calendar day. */
export function getStaffStatus(
  member: StaffStatusMember,
  today: string
): StaffStatus | null {
  if (member.status === "inactive") {
    return state("Staff credential withdrawn", "Withdrawn");
  }
  if (employmentNotActive(member)) {
    return state("Employment not active", "Inactive");
  }
  if (member.status !== "ready" && member.status !== "draft") {
    return state("Status not recognised", "Unknown");
  }
  if (member.registration_pending) {
    return attention("Staff access awaiting approval", "Approval");
  }
  if (member.account_active === false) {
    return attention("Account disabled", "Account");
  }
  if (!member.email_verified) {
    return attention(
      "Email not confirmed",
      "Email",
      `${member.name.trim().split(WHITESPACE, 1)[0] || "This person"} still has to confirm this address.`
    );
  }
  const missing = missingHrDetail(member);
  if (missing) return missing;
  if (!member.department_id) {
    return attention("No department set", "Department");
  }
  if (!member.grade_id) {
    return attention("No grade set", "Grade");
  }
  return probationStatus(member, today);
}

function missingHrDetail(member: StaffStatusMember) {
  if (member.employment_ready) return null;
  if (!member.employee_number?.trim()) {
    return attention("No employee number set", "Number");
  }
  if (!member.employment_type) {
    return attention("No employment type set", "Employment");
  }
  if (!member.start_date) {
    return attention("No start date set", "Start date");
  }
  return null;
}

function probationStatus(member: StaffStatusMember, today: string) {
  if (!member.probation_end_date || member.probation_completed_date) {
    return null;
  }
  const end = Date.parse(`${member.probation_end_date}T00:00:00Z`);
  const days = (end - Date.parse(`${today}T00:00:00Z`)) / DAY_MS;
  if (Number.isFinite(days) && days <= 30) {
    const date = SHORT_DATE.format(end);
    return attention(
      days < 0 ? `Probation ended ${date}` : `Probation ends ${date}`,
      "Probation"
    );
  }
  return null;
}

export function StaffStatusLabel({ status }: { status: StaffStatus | null }) {
  if (!status) return null;
  return (
    <span
      className={
        status.kind === "attention"
          ? "flex min-w-0 items-baseline gap-1.5 text-sm font-medium wrap-break-word"
          : "text-muted-foreground min-w-0 text-sm wrap-break-word"
      }
      data-staff-status
    >
      {status.kind === "attention" ? (
        <span className="bg-warning-soft text-warning-soft-foreground shrink-0 rounded-full p-0.5">
          <CircleAlert aria-hidden="true" className="size-3.5" />
        </span>
      ) : null}
      <span className="sr-only md:not-sr-only">{status.label}</span>
      <span aria-hidden="true" className="md:hidden">
        {status.short}
      </span>
    </span>
  );
}

export function StaffStatusNotice({ status }: { status: StaffStatus | null }) {
  if (!status) return null;
  if (status.kind === "state") {
    return <p className="text-muted-foreground text-sm">{status.label}</p>;
  }
  return (
    <div className="bg-warning-soft/30 text-foreground flex gap-3 rounded-lg p-4">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 wrap-anywhere">
        <p className="font-semibold">{status.label}</p>
        {status.detail ? <p className="text-sm">{status.detail}</p> : null}
      </div>
    </div>
  );
}
