"use client";

import type { GradeSetup, StaffRecord } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useId } from "react";
import {
  approveStaffAction,
  endAccessAction,
  saveSupervisorAction,
} from "@/app/[orgSlug]/staff/[userId]/manage/actions";
import { addWaitingAction } from "@/app/[orgSlug]/staff/waiting/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

const FORM_CLASS = "grid max-w-md min-w-0 gap-3";

/** Something these forms choose from did not load, so its form is not shown empty. */
export function ChoicesProblem({ what }: { what: string }) {
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load {what} just now. Refresh the page to try again.
    </p>
  );
}

/** A grade to choose, named with its department. */
export type GradeOption = Pick<GradeSetup, "id" | "label">;

function GradeField({
  chosen,
  grades,
  id,
}: {
  chosen?: string;
  grades: readonly GradeOption[];
  id: string;
}) {
  return (
    <label htmlFor={id}>
      Department and grade
      <select
        className={SELECT_CLASS}
        defaultValue={chosen ?? ""}
        id={id}
        name="grade"
        required
      >
        <option value="">Choose a department and grade</option>
        {grades.map((grade) => (
          <option key={grade.id} value={grade.id}>
            {grade.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Lets somebody who asked for staff access in. Shows only its answer once they are in. */
export function ApproveForm({
  grades,
  member,
  orgSlug,
}: {
  grades: readonly GradeOption[];
  member: StaffRecord;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    approveStaffAction.bind(null, orgSlug, member.user_id),
    SETUP_FORM_IDLE
  );
  if (!member.registration_pending) {
    return <SetupMessage state={state} />;
  }
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3">
      <h2 className="text-lg font-semibold" id={`${id}-title`}>
        Approve staff access
      </h2>
      <p className="max-w-xl text-sm">
        This account signs in as{" "}
        <strong className="wrap-anywhere">{member.email}</strong>. Make sure you
        know who this is first. They get ordinary staff access and an email.
        Other roles are given afterwards.
        {member.email_verified
          ? ""
          : " They have not confirmed their email address yet."}
      </p>
      <AccountForm {...form} className={FORM_CLASS} state={state}>
        <HiddenFields values={{ version: member.version ?? "" }} />
        <GradeField
          chosen={member.grade_id}
          grades={grades}
          id={`${id}-grade`}
          key={member.grade_id}
        />
        <div>
          <Button className="min-h-11" type="submit">
            {pending ? "Saving…" : "Approve staff access"}
          </Button>
        </div>
        <SetupMessage state={state} />
      </AccountForm>
    </section>
  );
}

/** Who the person reports to, and whether their work mailbox exists. */
export function SupervisorForm({
  choices,
  member,
  orgSlug,
}: {
  choices: readonly { id: string; name: string }[];
  member: StaffRecord;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    saveSupervisorAction.bind(null, orgSlug, member.user_id),
    SETUP_FORM_IDLE
  );
  const now = member.supervisor_id ?? "";
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3">
      <h2 className="text-lg font-semibold" id={`${id}-title`}>
        Supervisor and mailbox
      </h2>
      <AccountForm {...form} className={FORM_CLASS} state={state}>
        <HiddenFields values={{ version: member.version ?? "" }} />
        <label htmlFor={`${id}-supervisor`}>
          Supervisor
          <select
            className={SELECT_CLASS}
            defaultValue={now}
            id={`${id}-supervisor`}
            key={now}
            name="supervisor"
          >
            <option value="">No supervisor</option>
            {choices.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
        <p className="text-muted-foreground text-sm">
          People of the same department whose HR details are complete.
        </p>
        <CheckboxField
          defaultChecked={member.mailbox_ready}
          id={`${id}-mailbox`}
          key={String(member.mailbox_ready)}
          name="mailbox"
        >
          Their work mailbox exists
        </CheckboxField>
        <p className="text-muted-foreground text-sm">
          This is a note for HR. It gives no access and does not confirm the
          email address.
        </p>
        <div>
          <Button className="min-h-11" type="submit">
            {pending ? "Saving…" : "Save"}
          </Button>
        </div>
        <SetupMessage state={state} />
      </AccountForm>
    </section>
  );
}

/** Ends staff access. Shows only its answer once it has ended. */
export function EndAccessForm({
  ended,
  name,
  orgSlug,
  userId,
}: {
  ended: boolean;
  name: string;
  orgSlug: string;
  userId: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    endAccessAction.bind(null, orgSlug, userId),
    SETUP_FORM_IDLE
  );
  if (ended) {
    return (
      <section className="space-y-2">
        <SetupMessage state={state} />
        <p className="text-muted-foreground">Staff access has ended.</p>
      </section>
    );
  }
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3">
      <h2 className="text-lg font-semibold" id={`${id}-title`}>
        End staff access
      </h2>
      <p className="max-w-xl text-sm">
        For somebody who leaves. Their sign-in, staff card and roles stop at
        once. Their records stay.
      </p>
      <AccountForm {...form} className={FORM_CLASS} state={state}>
        <CheckboxField id={`${id}-sure`} name="sure">
          Yes, end the staff access of {name}
        </CheckboxField>
        <div>
          <Button className="min-h-11" type="submit" variant="destructive">
            {pending ? "Ending…" : "End staff access"}
          </Button>
        </div>
        <SetupMessage state={state} />
      </AccountForm>
    </section>
  );
}

/** Puts an account that no organisation has yet on the staff here. */
export function AddWaitingForm({
  account,
  grades,
  orgSlug,
}: {
  account: { id: string; name: string; version: string };
  grades: readonly GradeOption[];
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    addWaitingAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm {...form} className={FORM_CLASS} state={state}>
      <HiddenFields values={{ person: account.id, version: account.version }} />
      <GradeField grades={grades} id={`${id}-grade`} />
      <div>
        <Button
          aria-label={`Add ${account.name} to the staff`}
          className="min-h-11"
          type="submit"
          variant="outline"
        >
          {pending ? "Adding…" : "Add to the staff"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
