"use client";

import type { HeldRole, JobRole, JobRolesPlan } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { hrApiErrorMessage } from "@/components/hr/api-error";
import {
  isRefusal,
  isStepUpRequired,
  notKnownMessage,
  STEP_UP_AGAIN_MESSAGE,
} from "@/components/users/superuser-action-error";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { invalidateKeys } from "@/lib/hr-invalidation";
import { reportError } from "@/lib/report-error";
import { isConflict } from "./add-staff-form";
import {
  JobRoleCheckbox,
  JobRoleGroup,
  MembershipRoleList,
} from "./job-role-lines";
import type { ReviewedPlan } from "./setup-api";
import { confirmJobRoles } from "./setup-api";
import { useJobRolesPlan } from "./use-job-roles-plan";

const BLOCKED: Record<NonNullable<JobRolesPlan["blocked"]>, string> = {
  platform_account:
    "This is a platform account. It can already do everything, so a job suggests nothing for it.",
  not_employed:
    "This person is not employed here now, so their job suggests nothing.",
  own_access:
    "This is your own account. Another administrator must confirm your roles.",
};

/**
 * The roles of a person's job. With another job chosen but not saved it only shows what
 * would change. For the job they have it lets a superuser confirm: nothing starts or ends
 * before that. Roles that were given by hand are listed and never touched.
 */
export function JobRolesPerson({
  gradeId,
  name,
  open,
  saved,
  userId,
}: {
  /** The job that is chosen on the screen. */
  gradeId: string;
  name: string;
  /** Read only while the person is open on the page. */
  open: boolean;
  /** The chosen job is the one that is stored. */
  saved: boolean;
  userId: string;
}) {
  const query = useJobRolesPlan(gradeId, { enabled: open, userId });
  if (!(open && gradeId)) return null;
  return (
    <section
      aria-label={`Roles for the job of ${name}`}
      className="border-border mt-4 grid gap-3 border-t pt-4"
    >
      <h3 className="font-medium">
        {saved ? "Roles for this job" : "If you save this job"}
      </h3>
      {query.isPending && <p role="status">Loading the roles of this job…</p>}
      {query.isError && (
        <div className="grid justify-items-start gap-2">
          <p role="alert">The roles of this job could not be loaded.</p>
          <Button
            onClick={() => void query.refetch()}
            type="button"
            variant="outline"
          >
            Try again
          </Button>
        </div>
      )}
      {query.data && (
        <PlanView
          // Another proposal starts the ticks again; the same one keeps them.
          key={`${gradeId}:${query.data.revision}`}
          name={name}
          plan={query.data}
          saved={saved}
          userId={userId}
        />
      )}
    </section>
  );
}

function PlanView({
  name,
  plan,
  saved,
  userId,
}: {
  name: string;
  plan: ReviewedPlan;
  saved: boolean;
  userId: string;
}) {
  const queryClient = useQueryClient();
  const add = plan.add ?? [];
  const remove = plan.remove ?? [];
  // In place of a wider one that is proposed to end: ticked like that end, or the
  // person would lose the role altogether.
  const narrower = new Set(remove.map((role) => role.role_id));
  const usual = add.filter(
    (role) => !role.ask_first || narrower.has(role.role_id)
  );
  const separate = add.filter((role) => !usual.includes(role));
  const [giving, setGiving] = useState(() => usual.map((r) => r.role_id));
  const [ending, setEnding] = useState(() =>
    remove.map((r) => r.assignment_id)
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const section = useRef<HTMLDivElement>(null);
  const stepUp = useStepUpRetry(section, { offerPasskey: false });
  if (plan.blocked) return <p className="text-sm">{BLOCKED[plan.blocked]}</p>;

  const readAgain = () => invalidateKeys(queryClient, [[]]);
  async function confirm(afterCode = false) {
    setBusy(true);
    setMessage("");
    try {
      const done = await confirmJobRoles(userId, {
        grade_id: plan.grade_id,
        revision: plan.revision ?? "",
        add_role_ids: giving,
        remove_assignment_ids: ending,
      });
      toast.success(`${name}: ${said(done.added, done.removed)}`);
      void readAgain();
    } catch (error) {
      if (isStepUpRequired(error)) {
        if (afterCode) setMessage(STEP_UP_AGAIN_MESSAGE);
        else {
          stepUp.ask(() => void confirm(true), {
            notMade: `The roles of ${name} were not changed: it needs a fresh two-step check. Start again.`,
          });
        }
        return;
      }
      if (isRefusal(error)) {
        const text = hrApiErrorMessage(error);
        setMessage(text);
        // The page is older than what is stored: the new read replaces this message.
        if (isConflict(error)) {
          toast.error(`${name}: ${text}`);
          void readAgain();
        }
        return;
      }
      reportError(error, "job-roles-confirm");
      toast.error(
        `${name}: ${notKnownMessage("this was saved", "their roles")}`
      );
      void readAgain();
    } finally {
      setBusy(false);
    }
  }

  const locked = busy || stepUp.waiting;
  const nothing = giving.length + ending.length === 0;
  const giveBox = (role: JobRole) => (
    <JobRoleCheckbox
      checked={giving.includes(role.role_id)}
      disabled={locked}
      onChange={(on) => setGiving((ids) => toggled(ids, role.role_id, on))}
      role={role}
    />
  );
  const endBox = (role: HeldRole) => (
    <JobRoleCheckbox
      checked={ending.includes(role.assignment_id)}
      disabled={locked}
      onChange={(on) =>
        setEnding((ids) => toggled(ids, role.assignment_id, on))
      }
      role={role}
    />
  );
  return (
    <div className="grid gap-4" ref={section} tabIndex={-1}>
      {!plan.configured && (
        <p className="text-sm">
          Nobody has chosen roles for this job yet, so nothing is suggested.
        </p>
      )}
      {!saved && (
        <p className="text-sm">
          This is a preview. Saving the job gives none of these roles and, in
          the same department, takes none away: you confirm them here
          afterwards.
        </p>
      )}
      <JobRoleGroup
        hint="These end as soon as you save, because the job is in another department."
        roles={plan.ends_with_move ?? []}
        title="Ends with the move"
      />
      <JobRoleGroup roles={usual} title="Suggested for this job">
        {saved ? giveBox : undefined}
      </JobRoleGroup>
      <JobRoleGroup
        hint="Never ticked for you. Tick one only when this person needs it."
        roles={separate}
        title="Decide separately"
      >
        {saved ? giveBox : undefined}
      </JobRoleGroup>
      <JobRoleGroup
        hint="These came with a job. This job does not include them, or gives them only in its department."
        roles={remove}
        title={saved ? "Take away" : "Would be suggested to take away"}
      >
        {saved ? endBox : undefined}
      </JobRoleGroup>
      <JobRoleGroup roles={plan.keep ?? []} title="Has already" />
      <JobRoleGroup
        hint="Someone gave these by hand. This job does not include them, or gives them only in its department. They stay until someone ends them under Users."
        roles={plan.review ?? []}
        title="Given separately"
      />
      <MembershipRoleList roles={plan.membership_roles ?? []} />
      {saved && add.length + remove.length > 0 && (
        <div>
          <Button
            disabled={locked || nothing}
            onClick={() => void confirm()}
            type="button"
          >
            {busy ? "Saving…" : asked(giving.length, ending.length)}
          </Button>
        </div>
      )}
      {message && <p role="alert">{message}</p>}
      {stepUp.prompt}
    </div>
  );
}

function toggled(ids: string[], id: string, on: boolean): string[] {
  return on ? [...ids, id] : ids.filter((other) => other !== id);
}

function count(n: number): string {
  return n === 1 ? "1 role" : `${n} roles`;
}

function asked(give: number, end: number): string {
  if (give && end) return `Give ${count(give)} and take away ${count(end)}`;
  if (end) return `Take away ${count(end)}`;
  return give ? `Give ${count(give)}` : "Nothing chosen";
}

function said(added: string[], removed: string[]): string {
  return [
    added.length > 0 && `given ${added.join(", ")}`,
    removed.length > 0 && `taken away ${removed.join(", ")}`,
  ]
    .filter(Boolean)
    .join("; ");
}
