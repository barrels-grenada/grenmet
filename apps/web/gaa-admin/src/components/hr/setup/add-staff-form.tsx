"use client";

import type {
  GradeSetup,
  StaffAddInput,
  StaffAddResult,
} from "@barrelsgd/api-client";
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
import { reportError } from "@/lib/report-error";
import { addStaff } from "./setup-api";

/** The ordinary staff role is always given by approval, so it is not a choice. */
const STAFF_ROLE = "staff";
const NOT_VERIFIED_CODE = "email_verification_required";
const ROLE_NOT_LOADED =
  "Nobody was added. A role that you ticked is missing here, because not all roles could be loaded. Load the roles again, then save once more.";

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
function whyNotSaved(error: unknown, email: string): string | null {
  // What was typed is checked before it is sent.
  if (error instanceof ZodError) {
    return error.issues
      .map(
        ({ message, path }) =>
          `${path.join(" ").replaceAll("_", " ")}: ${message}`
      )
      .join("; ");
  }
  if (!isRefusal(error)) return null;
  const why = hrApiErrorMessage(error);
  // The API speaks to the owner of the address there, and starts with its own code word.
  return why.includes(NOT_VERIFIED_CODE)
    ? `Nothing was saved. ${email} is not confirmed yet, and only the staff role can be given before that. Untick the other roles and save again. The person confirms the address by signing in with an emailed code. Then you can give the other roles.`
    : why;
}

/** The role list is long: on a phone the answer would appear below the visible part. */
function bringIntoView(answer: HTMLElement | null) {
  answer?.scrollIntoView?.({ block: "nearest" });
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
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const grade = active.find((item) => item.id === gradeId);
  const section = useRef<HTMLDivElement>(null);
  const stepUp = useStepUpRetry(section);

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

  async function send(input: StaffAddInput, afterCode = false) {
    const known = new Set(visible.current.roles.map((role) => role.id));
    const wanted = input.role_ids ?? [];
    const body = { ...input, role_ids: wanted.filter((id) => known.has(id)) };
    // In a whole list a missing role is gone. In a part of it, nobody knows.
    if (visible.current.incomplete && body.role_ids.length < wanted.length) {
      fail(ROLE_NOT_LOADED, body.email);
      return;
    }
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      const result = await addStaff(body);
      if (stepUp.isGone()) toast.success(`${body.email}: ${result.message}`);
      else setMessage(result.message);
      onDone?.(result);
    } catch (error) {
      if (!isStepUpRequired(error)) {
        const why = whyNotSaved(error, body.email);
        const text =
          why ?? notKnownMessage("this was saved", `the person in ${checkIn}`);
        fail(text, body.email);
        if (isConflict(error)) onStale?.(`${body.email}: ${text}`);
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
      // A browser takes the focus from a button that is locked while it saves.
      if (document.activeElement === document.body) section.current?.focus();
    }
  }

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
              onChange={(event) => setGradeId(event.target.value)}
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
          {roles.length > 0 && (
            <fieldset className="grid gap-1">
              <legend className="text-sm font-medium">
                Roles (the staff role is included; other roles apply in the
                chosen department, or across the organisation where a department
                cannot limit them)
              </legend>
              {roles.map((role) => (
                <label
                  className="flex items-center gap-2 text-sm"
                  key={role.id}
                >
                  <input
                    checked={roleIds.includes(role.id)}
                    onChange={(event) =>
                      setRoleIds((current) =>
                        event.target.checked
                          ? [...current, role.id]
                          : current.filter((id) => id !== role.id)
                      )
                    }
                    type="checkbox"
                  />
                  {role.name}
                </label>
              ))}
            </fieldset>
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
            <Button disabled={busy || !grade || Boolean(waits)} type="submit">
              {busy ? "Saving…" : submitLabel}
            </Button>
          </div>
        </fieldset>
        {message && (
          <p
            className="scroll-mb-4"
            ref={bringIntoView}
            role={failed ? "alert" : "status"}
          >
            {failed ? message : `Done. ${message}`}
          </p>
        )}
      </form>
      {stepUp.prompt}
    </div>
  );
}
