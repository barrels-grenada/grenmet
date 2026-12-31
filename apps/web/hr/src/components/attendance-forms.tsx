"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId } from "react";
import {
  correctAttendanceAction,
  recordAttendanceAction,
} from "@/app/[orgSlug]/me/attendance/actions";
import { AccountForm } from "@/components/account-form";
import type { RuleState } from "@/components/rule-reason";
import { RuleReason } from "@/components/rule-reason";
import { HiddenFields, SetupMessage } from "@/components/setup-field";
import { BREAK_MAX, REMARKS_MAX } from "@/lib/attendance-shared";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

/** One shift as the forms need it; the times are values of `datetime-local` fields. */
export interface ShiftTimes {
  arrival: string;
  assignmentId: string;
  breakMinutes: number;
  departure: string;
  notes: string;
  revision: number;
  shiftDate: string;
}

function shiftFields(shift: ShiftTimes) {
  return {
    revision: String(shift.revision),
    roster_assignment_id: shift.assignmentId,
    shift_date: shift.shiftDate,
  };
}

function TimeFields({ id, shift }: { id: string; shift: ShiftTimes }) {
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <label className="grid gap-1" htmlFor={`${id}-arrived`}>
        Arrived
        <Input
          className="min-h-11"
          defaultValue={shift.arrival}
          id={`${id}-arrived`}
          name="arrived_at"
          type="datetime-local"
        />
      </label>
      <label className="grid gap-1" htmlFor={`${id}-left`}>
        Left
        <Input
          className="min-h-11"
          defaultValue={shift.departure}
          id={`${id}-left`}
          name="departed_at"
          type="datetime-local"
        />
      </label>
      <label className="grid gap-1" htmlFor={`${id}-break`}>
        Break in minutes
        <Input
          className="min-h-11"
          defaultValue={shift.breakMinutes}
          id={`${id}-break`}
          inputMode="numeric"
          max={BREAK_MAX}
          min={0}
          name="break_minutes"
          type="number"
        />
      </label>
    </div>
  );
}

/**
 * The times of one shift: marked as they happen, typed, saved, and sent. Once it is
 * sent only the answer stays here, and the correction form takes over.
 */
export function RecordShiftForm({
  locked,
  orgSlug,
  shift,
}: {
  locked: boolean;
  orgSlug: string;
  shift: ShiftTimes;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<RuleState>(
    recordAttendanceAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  if (locked) {
    return state.status === "done" ? <SetupMessage state={state} /> : null;
  }
  const rules = state.rules?.length;
  return (
    <AccountForm {...form} className="grid gap-4" state={state}>
      <HiddenFields values={shiftFields(shift)} />
      {/* Saved times replace what is in the fields, also a time that was marked. */}
      <div className="grid gap-4" key={shift.revision}>
        <TimeFields id={id} shift={shift} />
        <label className="grid gap-1" htmlFor={`${id}-notes`}>
          Remarks (needed when you change a time you saved before)
          <Input
            className="min-h-11"
            defaultValue={shift.notes}
            id={`${id}-notes`}
            maxLength={REMARKS_MAX}
            name="notes"
          />
        </label>
      </div>
      <RuleReason id={id} label="Reason for sending it anyway" state={state} />
      <div className="flex flex-wrap gap-2">
        {/* First, so that Enter in a field saves and sends nothing. */}
        <Button
          className="min-h-11"
          name="step"
          type="submit"
          value="save"
          variant="outline"
        >
          Save
        </Button>
        {shift.arrival ? null : (
          <Button
            className="min-h-11"
            name="step"
            type="submit"
            value="arrive"
            variant="outline"
          >
            I arrived now
          </Button>
        )}
        {shift.arrival && !shift.departure ? (
          <Button
            className="min-h-11"
            name="step"
            type="submit"
            value="leave"
            variant="outline"
          >
            I am leaving now
          </Button>
        ) : null}
        <Button className="min-h-11" name="step" type="submit" value="send">
          {rules ? "Send it anyway" : "Save and send to my supervisor"}
        </Button>
      </div>
      {pending ? <p role="status">Saving…</p> : null}
      {rules ? null : <SetupMessage state={state} />}
    </AccountForm>
  );
}

/** Other times for a shift that was sent. The recorded ones stay until this is approved. */
export function CorrectShiftForm({
  orgSlug,
  shift,
}: {
  orgSlug: string;
  shift: ShiftTimes;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<RuleState>(
    correctAttendanceAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  const rules = state.rules?.length;
  return (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center underline underline-offset-4">
        The times are wrong
      </summary>
      <AccountForm {...form} className="grid gap-4 pt-2" state={state}>
        <HiddenFields values={shiftFields(shift)} />
        <TimeFields id={id} shift={shift} />
        <label className="grid gap-1" htmlFor={`${id}-reason-given`}>
          What was wrong?
          <Input
            className="min-h-11"
            id={`${id}-reason-given`}
            maxLength={REMARKS_MAX}
            name="reason"
            required
          />
        </label>
        <RuleReason
          id={id}
          label="Reason for sending it anyway"
          state={state}
        />
        <div>
          <Button className="min-h-11" type="submit">
            {rules ? "Send it anyway" : "Send the correction"}
          </Button>
        </div>
        {pending ? <p role="status">Sending…</p> : null}
        {rules ? null : <SetupMessage state={state} />}
      </AccountForm>
    </details>
  );
}
