"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId, useState } from "react";
import {
  decideAgainAction,
  importPunchesAction,
  linkDeviceAction,
  removeLinkAction,
} from "@/app/[orgSlug]/terminal/actions";
import { AccountForm } from "@/components/account-form";
import { countsSummary } from "@/lib/terminal-format";
import type { TerminalImportState, TerminalState } from "@/lib/terminal-state";
import {
  TERMINAL_FILE_LIMIT_BYTES,
  TERMINAL_FILE_TOO_LARGE,
  TERMINAL_IDLE,
  TERMINAL_NAME_MAX,
} from "@/lib/terminal-state";
import { useKeptForm } from "@/lib/use-kept-form";

function Notice({ state }: { state: TerminalState }) {
  return state.message ? (
    <p className="text-sm" role={state.status === "error" ? "alert" : "status"}>
      {state.message}
    </p>
  ) : null;
}

/** Decide every held punch of the department again. A plain form with a server action. */
export function DecideAgainForm({
  departmentId,
  orgSlug,
}: {
  departmentId: string;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState<TerminalState, FormData>(
    decideAgainAction.bind(null, orgSlug, departmentId),
    TERMINAL_IDLE
  );
  return (
    <AccountForm
      action={action}
      aria-label="Decide held punches again"
      state={state}
    >
      <Button disabled={pending} type="submit" variant="outline">
        {pending ? "Deciding…" : "Decide again"}
      </Button>
      <Notice state={state} />
    </AccountForm>
  );
}

export interface MemberChoice {
  label: string;
  userId: string;
}

/** Link a terminal user ID to a person of the department. */
export function LinkDeviceForm({
  departmentId,
  members,
  orgSlug,
}: {
  departmentId: string;
  members: MemberChoice[];
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<TerminalState, FormData>(
    linkDeviceAction.bind(null, orgSlug, departmentId),
    TERMINAL_IDLE
  );
  return (
    <AccountForm
      action={action}
      aria-label="Link a device ID"
      className="grid max-w-md gap-3"
      state={state}
    >
      <label htmlFor={`${id}-device`}>
        Device user ID
        <Input
          autoComplete="off"
          className="font-mono"
          id={`${id}-device`}
          maxLength={32}
          name="device_user_id"
          required
        />
      </label>
      <label htmlFor={`${id}-employee`}>
        Employee
        <select
          className="border-input bg-background block w-full rounded-md border p-2 text-sm"
          defaultValue=""
          id={`${id}-employee`}
          name="user_id"
          required
        >
          <option value="">Choose an employee</option>
          {members.map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.label}
            </option>
          ))}
        </select>
      </label>
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Linking…" : "Link"}
        </Button>
      </div>
      <Notice state={state} />
    </AccountForm>
  );
}

/** Remove one device-ID link. Punches already recorded stay recorded. */
export function RemoveLinkForm({
  departmentId,
  deviceUserId,
  employeeName,
  orgSlug,
  terminalUserId,
}: {
  departmentId: string;
  deviceUserId: string;
  employeeName: string;
  orgSlug: string;
  terminalUserId: string;
}) {
  const [state, action, pending] = useActionState<TerminalState, FormData>(
    removeLinkAction.bind(null, orgSlug, departmentId),
    TERMINAL_IDLE
  );
  return (
    <AccountForm action={action} state={state}>
      <input name="terminal_user_id" type="hidden" value={terminalUserId} />
      <Button
        aria-label={`Remove device ID ${deviceUserId} from ${employeeName}`}
        disabled={pending}
        size="sm"
        type="submit"
        variant="ghost"
      >
        Remove
      </Button>
      <Notice state={state} />
    </AccountForm>
  );
}

/** How many lines that were not read are listed. */
const SHOWN = 20;

function ImportResult({
  duplicates,
  errors,
  new_punches,
  outcomes,
}: NonNullable<TerminalImportState["result"]>) {
  return (
    <div className="space-y-2 text-sm">
      {new_punches > 0 ? <p>{countsSummary(outcomes)}.</p> : null}
      {duplicates > 0 ? (
        <p>{duplicates} were imported before and are left out.</p>
      ) : null}
      {errors.length > 0 ? (
        <>
          <p className="font-medium">Lines that were not read</p>
          <ul className="list-disc pl-5">
            {errors.slice(0, SHOWN).map((item) => (
              <li
                className="wrap-anywhere"
                key={`${item.line}-${item.message}`}
              >
                Line {item.line}: {item.message}
              </li>
            ))}
          </ul>
          {errors.length > SHOWN ? (
            <p>And {errors.length - SHOWN} more.</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** Upload the log exported from a terminal, up to 1 MB and 1000 lines. */
export function ImportPunchesForm({
  departmentId,
  orgSlug,
}: {
  departmentId: string;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<TerminalImportState>(
    importPunchesAction.bind(null, orgSlug, departmentId),
    TERMINAL_IDLE
  );
  const [tooLarge, setTooLarge] = useState(false);
  return (
    <AccountForm
      {...form}
      aria-label="Upload an export"
      className="grid max-w-md gap-4 text-sm"
      onSubmit={(event) => {
        const input = event.currentTarget.elements.namedItem("file");
        const file = input instanceof HTMLInputElement && input.files?.[0];
        const over =
          file instanceof File && file.size > TERMINAL_FILE_LIMIT_BYTES;
        setTooLarge(over);
        if (over) {
          event.preventDefault();
        } else {
          form.onSubmit(event);
        }
      }}
      state={state}
    >
      <label className="space-y-1" htmlFor={`${id}-terminal`}>
        <span>Name of the terminal</span>
        <Input
          aria-describedby={`${id}-terminal-help`}
          className="min-h-11"
          defaultValue={state.terminal}
          id={`${id}-terminal`}
          maxLength={TERMINAL_NAME_MAX}
          name="terminal"
          required
        />
      </label>
      <p className="text-muted-foreground -mt-2" id={`${id}-terminal-help`}>
        For example Main gate. Use the same name every time, so that nothing is
        imported twice.
      </p>
      <label className="space-y-1" htmlFor={`${id}-file`}>
        <span>Export file</span>
        <Input
          accept=".txt,.dat,.csv,text/plain,text/csv"
          className="min-h-11"
          id={`${id}-file`}
          name="file"
          onChange={() => setTooLarge(false)}
          required
          type="file"
        />
      </label>
      <Button
        className="min-h-11 w-fit aria-disabled:opacity-50"
        disabled={pending}
        focusableWhenDisabled
        type="submit"
      >
        Import punches
      </Button>
      <Notice
        state={
          tooLarge
            ? { message: TERMINAL_FILE_TOO_LARGE, status: "error" }
            : state
        }
      />
      {state.result && !tooLarge ? <ImportResult {...state.result} /> : null}
    </AccountForm>
  );
}
