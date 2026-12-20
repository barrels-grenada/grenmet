"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useActionState } from "react";
import {
  createRoleAction,
  deleteRoleAction,
  updateRoleAction,
} from "@/app/(console)/roles/actions";
import { StepUpForm } from "@/components/step-up-form";
import type { RoleFormState, RoleFormValues } from "@/lib/roles-form";
import {
  emptyRoleState,
  ROLE_DESCRIPTION_MAX,
  ROLE_NAME_MAX,
} from "@/lib/roles-form";

// Role writes return the API's refusal into form state (useActionState), so the message
// sits next to the fields. Fields remount from `state.values` via `key={attempt}`.
// The step-up code form sits outside the keyed form (it cannot nest a form, and a
// remount would drop its result).

function StepUpSlot({ state }: { state: RoleFormState }) {
  return state.stepUp ? <StepUpForm attempt={state} /> : null;
}

function FormMessages({ state }: { state: RoleFormState }) {
  return (
    <>
      {state.message ? (
        <p className="text-destructive text-sm" role="alert">
          {state.message}
        </p>
      ) : null}
      {state.notice ? (
        <p className="text-sm" role="status">
          {state.notice}
        </p>
      ) : null}
    </>
  );
}

function RoleFields({ values }: { values: RoleFormValues }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="space-y-2">
        <Label htmlFor="role-name">Name</Label>
        <Input
          defaultValue={values.name}
          id="role-name"
          maxLength={ROLE_NAME_MAX}
          name="name"
          required
        />
      </div>
      <div className="space-y-2 md:col-span-2">
        <Label htmlFor="role-description">Description</Label>
        <Textarea
          defaultValue={values.description}
          id="role-description"
          maxLength={ROLE_DESCRIPTION_MAX}
          name="description"
          rows={2}
        />
        <p className="text-muted-foreground text-xs">
          Up to {ROLE_DESCRIPTION_MAX} characters. Optional.
        </p>
      </div>
    </div>
  );
}

export function RoleCreateForm() {
  const [state, action, pending] = useActionState(
    createRoleAction,
    emptyRoleState()
  );
  return (
    <>
      <form action={action} className="space-y-4" key={state.attempt}>
        <RoleFields values={state.values} />
        <FormMessages state={state} />
        <Button disabled={pending} type="submit">
          {pending ? "Creating…" : "Create role"}
        </Button>
      </form>
      <StepUpSlot state={state} />
    </>
  );
}

export function RoleEditForm({
  roleId,
  initial,
}: {
  roleId: string;
  initial: RoleFormValues;
}) {
  const [state, action, pending] = useActionState(
    updateRoleAction,
    emptyRoleState(initial)
  );
  return (
    <>
      <form action={action} className="space-y-4" key={state.attempt}>
        <input name="role_id" type="hidden" value={roleId} />
        <RoleFields values={state.values} />
        <FormMessages state={state} />
        <Button disabled={pending} type="submit" variant="outline">
          {pending ? "Saving…" : "Save role"}
        </Button>
      </form>
      <StepUpSlot state={state} />
    </>
  );
}

/** Behind a disclosure: deleting is refused while anyone still holds the role. */
export function RoleDeleteForm({ roleId }: { roleId: string }) {
  const [state, action, pending] = useActionState(
    deleteRoleAction,
    emptyRoleState()
  );
  return (
    <>
      <form action={action} className="space-y-3">
        <input name="role_id" type="hidden" value={roleId} />
        <p className="text-muted-foreground text-sm">
          Deleting removes the role. It is refused while anyone still holds it;
          revoke it from each person first.
        </p>
        <FormMessages state={state} />
        <Button disabled={pending} type="submit" variant="destructive">
          {pending ? "Deleting…" : "Delete role"}
        </Button>
      </form>
      <StepUpSlot state={state} />
    </>
  );
}
