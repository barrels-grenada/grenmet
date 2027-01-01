"use client";

import type { GradeSetup, StaffAddResult } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ZodError } from "zod";
import { hrApiErrorMessage } from "@/components/hr/api-error";
import { PagesNotice } from "@/components/users/pages-notice";
import {
  isRefusal,
  isStepUpRequired,
  notKnownMessage,
  STEP_UP_AGAIN_MESSAGE,
} from "@/components/users/superuser-action-error";
import { useAllRoles } from "@/components/users/use-all-pages";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import { reportError } from "@/lib/report-error";
import {
  JobRoleCheckbox,
  JobRoleGroup,
  MembershipRoleList,
} from "./job-role-lines";
import { useJobRolesOn } from "./job-roles-switch";
import type { ReviewedPlan, ReviewedStaffInput } from "./setup-api";
import { addStaff } from "./setup-api";
import { useJobRolesPlan } from "./use-job-roles-plan";

/** The ordinary staff role is always given by approval, so it is not a choice. */
const STAFF_ROLE = "staff";
const ROLE_NOT_LOADED =
  "Nobody was added. A role that you ticked is missing here, because not all roles could be loaded. Load the roles again, then save once more.";

const VERIFY_FIRST =
  "Nobody was added. This person has not confirmed their email address yet, so they can only get ordinary staff access. To add them now, untick the roles. When they have signed in once, open them in HR Setup and confirm the roles of their job.";

interface AddStaffFormProps {
  /** The name of the list where the reader can look for the person, as the screen calls it. */
  checkIn: string;
  /** Pre-fills the grade, for a pending registration that already has one. */
  defaultGradeId?: string;
  /** A fixed address (a pending registration); otherwise the person is typed in. */
  email?: string;
  /** The pending registration's user id: the server refuses if the email no longer matches it. */
  expectedUserId?: string;
  /** The version of the person's row the page shows: an older page is refused with a 409. */
  expectedVersion?: string | null;
  grades: GradeSetup[];
  /** Called after a successful save with what the server did. */
  onDone?: (result: StaffAddResult) => void;
  /** Called with what to say when the answer never came: it can have been saved all the same. */
  onNotKnown?: (text: string) => void;
  /** Called with what to say after a 409: the person changed after the page was read, so read it again. The form may start anew with that read, and its own message goes with it. */
  onStale?: (text: string) => void;
  organisationId?: string;
  submitLabel?: string;
  /** Why nothing can be sent for now. What was chosen stays. */
  waits?: string;
}

/** True for a 409: the API refused because the stored person is newer than the page. */
export function isConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 409
  );
}

/** Why nothing was saved, or null when nobody knows whether it was. */
function whyNotSaved(error: unknown): string | null {
  // What was typed is checked before it is sent.
  if (error instanceof ZodError) {
    return error.issues
      .map(
        ({ message, path }) =>
          `${path.join(" ").replaceAll("_", " ")}: ${message}`
      )
      .join("; ");
  }
  return isRefusal(error) ? hrApiErrorMessage(error) : null;
}

/**
 * Add staff (#3237): one form for the account, department, grade, roles and
 * approval. The same form approves a self-registered pending account.
 */
export function AddStaffForm({
  checkIn,
  defaultGradeId = "",
  email,
  expectedUserId,
  expectedVersion,
  grades,
  onDone,
  onNotKnown,
  onStale,
  organisationId,
  submitLabel = "Add staff",
  waits,
}: AddStaffFormProps) {
  const fieldId = useId();
  const rolesQuery = useAllRoles();
  const roles = useMemo(
    () => (rolesQuery.data?.items ?? []).filter((r) => r.name !== STAFF_ROLE),
    [rolesQuery.data]
  );
  // A retry without cached data is pending again. Keep its button mounted.
  const rolesGap =
    rolesQuery.isError || (rolesQuery.isPending && rolesQuery.isFetched)
      ? "failed"
      : (rolesQuery.data?.gap ?? null);
  const active = grades.filter((grade) => grade.is_active);
  const [gradeId, setGradeId] = useState(defaultGradeId);
  const jobRoles = useJobRolesOn();
  const plan = useJobRolesPlan(gradeId, { enabled: jobRoles });
  const [reviewed, setReviewed] = useState<ReviewedPlan>();
  // An old proposal from the cache is never the one that is reviewed. Once a read has
  // ended, it stays on the screen while later reads refresh the cache.
  if (jobRoles && !reviewed && plan.isSuccess && plan.fetchStatus === "idle")
    setReviewed(plan.data);
  const [manual, setManual] = useState<ReadonlyMap<string, boolean>>(
    () => new Map()
  );
  const suggested = jobRoles
    ? (reviewed?.add ?? []).filter((role) => !manual.has(role.role_id))
    : [];
  // What the person at the screen decided; every other box follows the job.
  const [decided, setDecided] = useState<ReadonlyMap<string, boolean>>(
    () => new Map()
  );
  const usual = suggested.filter((role) => !role.ask_first);
  const separate = suggested.filter((role) => role.ask_first);
  const selected = suggested.filter(
    (role) => decided.get(role.role_id) ?? !role.ask_first
  );
  const roleIds = [
    ...selected.map((role) => role.role_id),
    ...[...manual].filter(([, on]) => on).map(([id]) => id),
  ];
  const wide = selected
    .filter((role) => role.wider_than_department)
    .map((role) => role.role_id);
  const decide = (id: string, on: boolean) =>
    setDecided((current) => {
      const next = new Map(current);
      next.delete(id);
      return next.set(id, on);
    });
  const others = roles.filter(
    (role) => !suggested.some((line) => line.role_id === role.id)
  );
  const suggestionsWait =
    jobRoles &&
    Boolean(gradeId) &&
    !reviewed &&
    (plan.isPending || plan.fetchStatus !== "idle");
  /** A new proposal and no ticks; what was typed stays. */
  function reviewAgain() {
    if (!jobRoles) return;
    void plan.refetch();
    setReviewed(undefined);
    setDecided(new Map());
    setManual(new Map());
  }
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const grade = active.find((item) => item.id === gradeId);
  const section = useRef<HTMLDivElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const stepUp = useStepUpRetry(section);
  const rememberFocus = useKeepFocus(busy || stepUp.waiting, section);

  function fail(text: string, whom: string) {
    if (stepUp.isGone()) {
      toast.error(`${whom}: ${text}`);
      return;
    }
    setFailed(true);
    setMessage(text);
  }

  // The role list can refresh even while the fields are locked for a code.
  const visible = useRef({ incomplete: Boolean(rolesGap), roles });
  useLayoutEffect(() => {
    visible.current = { incomplete: Boolean(rolesGap), roles };
  }, [roles, rolesGap]);

  async function send(input: ReviewedStaffInput, afterCode = false) {
    const known = new Set(visible.current.roles.map((role) => role.id));
    const wanted = input.role_ids ?? [];
    const body = {
      ...input,
      role_ids: wanted.filter((id) => known.has(id)),
      suggested_role_ids: input.suggested_role_ids?.filter((id) =>
        known.has(id)
      ),
      organisation_wide_role_ids: input.organisation_wide_role_ids?.filter(
        (id) => known.has(id)
      ),
    };
    // In a whole list a missing role is gone. In a part of it, nobody knows.
    if (visible.current.incomplete && body.role_ids.length < wanted.length) {
      fail(ROLE_NOT_LOADED, body.email);
      return;
    }
    if (!afterCode) rememberFocus();
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      const result = await addStaff(body);
      if (stepUp.isGone()) toast.success(`${body.email}: ${result.message}`);
      else if (jobRoles && emailField.current) {
        // The email and the ticks were for this person, not for the next one.
        emailField.current.value = "";
        setMessage(`${body.email}: ${result.message}`);
      } else setMessage(result.message);
      reviewAgain();
      onDone?.(result);
    } catch (error) {
      if (!isStepUpRequired(error)) {
        const why = whyNotSaved(error);
        const text =
          why ?? notKnownMessage("this was saved", `the person in ${checkIn}`);
        fail(
          jobRoles && text.includes("email_verification_required")
            ? VERIFY_FIRST
            : text,
          body.email
        );
        if (isConflict(error)) {
          onStale?.(`${body.email}: ${text}`);
          reviewAgain();
        }
        if (why === null) {
          reportError(error, "add-staff");
          onNotKnown?.(`${body.email}: ${text}`);
        }
      } else if (afterCode) fail(STEP_UP_AGAIN_MESSAGE, body.email);
      else {
        stepUp.ask(() => void send(body, true), {
          notMade: `${body.email} was not added: it needs a fresh two-step check. Start again.`,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  const othersChosen = others.filter((role) =>
    roleIds.includes(role.id)
  ).length;
  const otherBoxes = others.map((role) => (
    <label className="flex items-center gap-2 text-sm" key={role.id}>
      <input
        checked={roleIds.includes(role.id)}
        onChange={(event) => {
          const checked = event.target.checked;
          setManual((current) => {
            const next = new Map(current);
            next.delete(role.id);
            return next.set(role.id, checked);
          });
        }}
        type="checkbox"
      />
      {role.name}
    </label>
  ));

  // The prompt is a form of its own, so it sits beside this one, not inside it.
  return (
    <div className="grid gap-3" ref={section} tabIndex={-1}>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!grade) return;
          const typed = String(
            new FormData(event.currentTarget).get("email") ?? ""
          ).trim();
          void send({
            email: email ?? typed,
            expected_user_id: expectedUserId,
            expected_version: expectedVersion ?? undefined,
            organisation_id: organisationId,
            department_id: grade.department_id,
            grade_id: grade.id,
            role_ids: roleIds,
            organisation_wide_role_ids: wide.length > 0 ? wide : undefined,
            suggested_role_ids: jobRoles
              ? selected.map((role) => role.role_id)
              : undefined,
            suggestions_revision: jobRoles ? reviewed?.revision : undefined,
          });
        }}
      >
        <fieldset
          className="grid min-w-0 gap-3"
          disabled={busy || stepUp.waiting}
        >
          {email ? (
            <p className="text-sm">
              Adding <span className="font-medium">{email}</span>
            </p>
          ) : (
            <label htmlFor={`${fieldId}-email`}>
              Email address
              <Input
                autoComplete="off"
                id={`${fieldId}-email`}
                name="email"
                ref={emailField}
                required
                type="email"
              />
            </label>
          )}
          <label htmlFor={`${fieldId}-grade`}>
            Department and grade
            <select
              className="border-border bg-background block w-full rounded border p-2"
              id={`${fieldId}-grade`}
              onChange={(event) => {
                setGradeId(event.target.value);
                // Another job is another proposal: nothing of the last one stays ticked.
                if (jobRoles) {
                  setReviewed(undefined);
                  setDecided(new Map());
                  setManual(new Map());
                }
              }}
              required
              value={gradeId}
            >
              <option value="">Choose a department and grade</option>
              {active.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.department_id} — {item.label}
                </option>
              ))}
            </select>
          </label>
          {suggestionsWait && (
            <p role="status">Loading the roles of this job…</p>
          )}
          {jobRoles && plan.isError && (
            <p role="alert">
              The roles of this job could not be loaded. You can still choose
              roles yourself.
            </p>
          )}
          <JobRoleGroup roles={usual} title="Suggested for this job">
            {(role) => (
              <JobRoleCheckbox
                checked={roleIds.includes(role.role_id)}
                onChange={(on) => decide(role.role_id, on)}
                role={role}
              />
            )}
          </JobRoleGroup>
          <JobRoleGroup
            hint="Never ticked for you. Tick one only when this person needs it."
            roles={separate}
            title="Decide separately"
          >
            {(role) => (
              <JobRoleCheckbox
                checked={roleIds.includes(role.role_id)}
                onChange={(on) => decide(role.role_id, on)}
                role={role}
              />
            )}
          </JobRoleGroup>
          <MembershipRoleList
            roles={jobRoles ? (reviewed?.membership_roles ?? []) : []}
          />
          {others.length > 0 && !reviewed?.configured && (
            <fieldset className="grid gap-1">
              <legend className="text-sm font-medium">
                {suggested.length > 0 ? "Other roles" : "Roles"} (the staff role
                is included; other roles apply in the chosen department, or
                across the organisation where a department cannot limit them)
              </legend>
              {otherBoxes}
            </fieldset>
          )}
          {others.length > 0 && reviewed?.configured && (
            // The job has a list, so a role outside it is an exception to look for.
            <details>
              <summary className="cursor-pointer text-sm font-medium">
                Other roles ({others.length}
                {othersChosen > 0 && `, ${othersChosen} ticked`})
              </summary>
              <p className="text-muted-foreground my-2 text-sm">
                This job does not suggest these. Ordinary staff access is always
                included. A role applies in the chosen department, or across the
                organisation where a department cannot limit it.
              </p>
              <div className="grid gap-1">{otherBoxes}</div>
            </details>
          )}
          {rolesGap && (
            <PagesNotice
              busy={rolesQuery.isFetching}
              gaps={[["roles", rolesGap]]}
              onRetry={() => {
                rolesQuery.refetch({ cancelRefetch: false });
              }}
            />
          )}
          {waits && (
            <p className="text-sm" role="note">
              {waits}
            </p>
          )}
          <div>
            <Button
              disabled={busy || !grade || Boolean(waits) || suggestionsWait}
              type="submit"
            >
              {busy ? "Saving…" : submitLabel}
            </Button>
          </div>
        </fieldset>
        {message && (
          <p role={failed ? "alert" : "status"}>
            {failed ? message : `Done. ${message}`}
          </p>
        )}
      </form>
      {stepUp.prompt}
    </div>
  );
}
