"use client";

import type {
  HeldRole,
  JobMembershipRole,
  JobRole,
} from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { useId } from "react";

const REACH: Record<JobRole["reach"], string> = {
  own: "Own records only",
  department: "This department only",
  organisation:
    "The whole organisation, because this role cannot be limited to a department",
};

const day = (moment: string) =>
  new Date(moment).toLocaleString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "America/Grenada",
  });

/** What a role allows, how far it works and what to think about before giving it. */
export function JobRoleFacts({ role }: { role: HeldRole | JobRole }) {
  const risks = role.high_risk_permissions ?? [];
  const covered = role.covered_by ?? [];
  return (
    <>
      <span className="text-muted-foreground block">
        {role.description ? `${role.description}. ` : ""}
        {role.wider_than_department ? (
          <span className="text-foreground font-medium">
            The whole organisation, not only this department
          </span>
        ) : (
          REACH[role.reach]
        )}
        .{role.from_job ? ` Comes from ${role.from_job}.` : ""}
      </span>
      {role.ends_at && (
        <span className="block">Ends on {day(role.ends_at)}.</span>
      )}
      {covered.length > 0 && (
        <span className="text-muted-foreground block">
          Adds nothing for someone with {covered.join(" or ")}.
        </span>
      )}
      {risks.length > 0 && (
        <span className="block">High risk: {risks.join("; ")}.</span>
      )}
    </>
  );
}

export function JobRoleCheckbox({
  checked,
  disabled,
  onChange,
  role,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  role: HeldRole | JobRole;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-sm">
      <input
        aria-describedby={`${id}-facts`}
        checked={checked}
        className="mt-1"
        disabled={disabled}
        id={id}
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      <div className="min-w-0 wrap-anywhere">
        <label className="font-medium" htmlFor={id}>
          {role.name}
        </label>
        <span id={`${id}-facts`}>
          <JobRoleFacts role={role} />
        </span>
      </div>
    </div>
  );
}

/** A titled group of roles; nothing when it is empty. */
export function JobRoleGroup<T extends HeldRole | JobRole>({
  children,
  hint,
  roles,
  title,
}: {
  /** One role. Left out: the roles are only listed. */
  children?: (role: T) => ReactNode;
  hint?: string;
  roles: readonly T[];
  title: string;
}) {
  if (roles.length === 0) return null;
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="text-sm font-medium">{title}</legend>
      {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
      {roles.map((role) => (
        <div
          className="min-w-0 text-sm wrap-anywhere"
          key={"assignment_id" in role ? role.assignment_id : role.role_id}
        >
          {children ? (
            children(role)
          ) : (
            <>
              <span className="font-medium">{role.name}</span>
              <JobRoleFacts role={role} />
            </>
          )}
        </div>
      ))}
    </fieldset>
  );
}

/** Roles of the organisation's member list: named by the job, given somewhere else. */
export function MembershipRoleList({
  roles,
}: {
  roles: readonly JobMembershipRole[];
}) {
  if (roles.length === 0) return null;
  return (
    <div className="grid gap-1 text-sm">
      <p className="font-medium">Given in the organisation’s member list</p>
      <p className="text-muted-foreground">
        This page cannot give these. Someone who manages the organisation’s
        members does that.
      </p>
      <ul className="grid gap-1">
        {roles.map((role) => (
          <li key={role.role_key}>
            <span className="font-medium">{role.label}</span>
            {role.held ? " (has it now)" : ""}
            <span className="text-muted-foreground block">
              {role.description}
              {role.owner_only
                ? " Only an owner with two-step sign-in can give it."
                : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
