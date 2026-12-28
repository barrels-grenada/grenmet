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

function attention(label: string, short: string, detail?: string): StaffStatus {
  return { kind: "attention", label, short, detail };
}

function state(label: string, short: string): StaffStatus {
  return { kind: "state", label, short };
}

export function hasHrDetails(member: StaffSetup): boolean {
  return Boolean(
    member.employee_number?.trim() &&
      member.employment_type &&
      member.start_date
  );
}

/** One status, in priority order. The date is the server's UTC calendar day. */
export function getStaffStatus(
  member: StaffSetup & Pick<StaffRecord, "employment_status">,
  today: string
): StaffStatus | null {
  if (member.status === "inactive") {
    return state("Staff credential withdrawn", "Withdrawn");
  }
  if (
    member.employment_status
      ? member.employment_status !== "ACTIVE"
      : member.status === "draft" && hasHrDetails(member)
  ) {
    // The list API has no employment_status. A complete draft indicates
    // inactive employment. An incomplete draft cannot tell us its state.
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

function missingHrDetail(member: StaffSetup) {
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

function probationStatus(member: StaffSetup, today: string) {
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
      <div>
        <p className="font-semibold">{status.label}</p>
        {status.detail ? <p className="text-sm">{status.detail}</p> : null}
      </div>
    </div>
  );
}
