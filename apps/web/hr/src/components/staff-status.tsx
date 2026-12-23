import type { StaffSetup } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";

// The generated field is still a string. Use its union once the API narrows it.
type SetupStatus = string extends StaffSetup["status"]
  ? "ready" | "draft" | "inactive"
  : StaffSetup["status"];

const STATUS: Record<
  SetupStatus,
  {
    label: string;
    variant: "solid-success" | "solid-warning" | "solid-light";
  }
> = {
  ready: { label: "HR details ready", variant: "solid-success" },
  draft: { label: "HR details incomplete", variant: "solid-warning" },
  // The staff credential was revoked, by offboarding or account deletion. The
  // employment can still be active, and the account can be made active again
  // while the credential stays revoked, so this says nothing of either.
  inactive: { label: "Staff credential withdrawn", variant: "solid-light" },
};

const NOT_ACTIVE = {
  label: "Employment not active",
  variant: "solid-light",
} as const;

const UNKNOWN_STATUS = {
  label: "Status not recognised",
  variant: "solid-light",
} as const;

function isSetupStatus(status: StaffSetup["status"]): status is SetupStatus {
  return Object.hasOwn(STATUS, status);
}

/** The details the API asks for before it calls a record ready. */
function hasHrDetails(member: StaffSetup): boolean {
  return Boolean(
    member.employee_number && member.employment_type && member.start_date
  );
}

function statusBadge(member: StaffSetup) {
  if (!isSetupStatus(member.status)) {
    return UNKNOWN_STATUS;
  }
  // The API also answers "draft" when every detail is there but the employment
  // is not active, so nothing is missing from that record.
  if (member.status === "draft" && hasHrDetails(member)) {
    return NOT_ACTIVE;
  }
  return STATUS[member.status];
}

export function StaffStatusBadge({ member }: { member: StaffSetup }) {
  const badge = statusBadge(member);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

/**
 * The "Staff access" fact. A revoked credential does not tell whether the person
 * can sign in, so there it is left out instead of guessed.
 */
export function StaffAccessFact({ member }: { member: StaffSetup }) {
  if (member.status === "inactive") {
    return null;
  }
  return (
    <StaffFact
      label="Staff access"
      value={member.registration_pending ? "approval needed" : "approved"}
    />
  );
}

/** The "HR details" fact, about the details alone and not the employment. */
export function HrDetailsFact({ member }: { member: StaffSetup }) {
  return (
    <StaffFact
      label="HR details"
      value={
        member.employment_ready || hasHrDetails(member) ? "ready" : "incomplete"
      }
    />
  );
}

/** One label and value pair in a staff record. */
export function StaffFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-1 text-sm">
      <dt className="text-muted-foreground">{label}:</dt>
      <dd>{value}</dd>
    </div>
  );
}
