import type {
  HeldRole,
  JobMembershipRole,
  JobRole,
} from "@barrelsgd/api-client";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { ReactNode } from "react";

const REACH: Record<JobRole["reach"], string> = {
  department: "This department only",
  organisation:
    "The whole organisation, because this role cannot be limited to a department",
  own: "Own records only",
};

const DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  hour: "numeric",
  hour12: true,
  minute: "2-digit",
  month: "long",
  timeZone: "America/Grenada",
  year: "numeric",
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
      {role.ends_at ? (
        <span className="block">
          Ends on {DAY.format(new Date(role.ends_at))}.
        </span>
      ) : null}
      {covered.length > 0 ? (
        <span className="text-muted-foreground block">
          Adds nothing for someone with {covered.join(" or ")}.
        </span>
      ) : null}
      {risks.length > 0 ? (
        <span className="block">High risk: {risks.join("; ")}.</span>
      ) : null}
    </>
  );
}

/** One role to tick; `value` is what the form sends. */
export function JobRoleBox({
  children,
  defaultChecked,
  id,
  name,
  role,
  value,
}: {
  children?: ReactNode;
  defaultChecked: boolean;
  id: string;
  name: string;
  role: HeldRole | JobRole;
  value: string;
}) {
  return (
    <div className="group/role flex items-start gap-3 text-sm">
      <input
        aria-describedby={`${id}-facts`}
        className="peer mt-3.5 size-4 shrink-0"
        defaultChecked={defaultChecked}
        id={id}
        name={name}
        type="checkbox"
        value={value}
      />
      <div className="min-w-0 wrap-anywhere">
        <label className="flex min-h-11 items-center font-medium" htmlFor={id}>
          {role.name}
        </label>
        <div id={`${id}-facts`}>
          <JobRoleFacts role={role} />
        </div>
        {children}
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
  if (roles.length === 0) {
    return null;
  }
  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="font-semibold">{title}</legend>
      {hint ? <p className="text-muted-foreground text-sm">{hint}</p> : null}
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
  if (roles.length === 0) {
    return null;
  }
  return (
    <section className="grid gap-1 text-sm">
      <p className="text-base font-semibold">
        Given in the organisation’s member list
      </p>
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
    </section>
  );
}

/** The API asks for a fresh code; one stays good for a few minutes. */
export function CodeField({ id }: { id: string }) {
  return (
    <label className="grid max-w-xs gap-1 text-sm" htmlFor={id}>
      Authenticator code
      <Input
        aria-describedby={`${id}-hint`}
        autoComplete="one-time-code"
        className="min-h-11"
        id={id}
        inputMode="numeric"
        name="code"
      />
      <span className="text-muted-foreground" id={`${id}-hint`}>
        Leave it empty if you entered one in the last few minutes.
      </span>
    </label>
  );
}
