"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  decideAgainAction,
  linkDeviceAction,
  removeLinkAction,
} from "@/app/[orgSlug]/terminal/actions";
import { AccountForm } from "@/components/account-form";
import type { TerminalState } from "@/lib/terminal-state";
import { TERMINAL_IDLE } from "@/lib/terminal-state";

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
