"use client";

import type { PublicHolidayPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  removeHolidayAction,
  saveHolidayAction,
} from "@/app/[orgSlug]/setup/holidays/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SetupMessage,
} from "@/components/setup-field";
import { HOLIDAY_NAME_MAX } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

/** Add or edit a public holiday: a plain form with a server action. */
export function HolidayForm({
  holiday,
  orgSlug,
}: {
  holiday?: PublicHolidayPublic;
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    saveHolidayAction.bind(null, orgSlug, holiday?.id ?? ""),
    SETUP_FORM_IDLE
  );
  const submitLabel = holiday ? "Save holiday" : "Add holiday";
  return (
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
      {holiday?.source ? (
        <input name="source" type="hidden" value={holiday.source} />
      ) : null}
      <label htmlFor={`${id}-name`}>
        Holiday name
        <Input
          autoComplete="off"
          className="min-h-11"
          defaultValue={holiday?.name}
          id={`${id}-name`}
          maxLength={HOLIDAY_NAME_MAX}
          name="name"
          required
        />
      </label>
      <label htmlFor={`${id}-date`}>
        Date
        <Input
          className="min-h-11"
          defaultValue={holiday?.holiday_date}
          id={`${id}-date`}
          name="date"
          required
          type="date"
        />
      </label>
      <CheckboxField
        defaultChecked={holiday?.is_recurring}
        id={`${id}-recurring`}
        name="recurring"
      >
        Falls on this date every year
      </CheckboxField>
      <CheckboxField
        defaultChecked={holiday?.needs_verification}
        id={`${id}-verify`}
        name="verify"
      >
        Date still to be confirmed
      </CheckboxField>
      <div>
        <Button className="min-h-11" disabled={pending} type="submit">
          {pending ? "Saving…" : submitLabel}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** Removes a holiday that is wrong, for every organisation. */
export function RemoveHolidayForm({
  holiday,
  orgSlug,
}: {
  holiday: PublicHolidayPublic;
  orgSlug: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    removeHolidayAction.bind(null, orgSlug, holiday.id),
    SETUP_FORM_IDLE
  );
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3">
      <h2 className="text-lg font-semibold" id={`${id}-title`}>
        Remove this holiday
      </h2>
      <AccountForm {...form} className="grid max-w-md gap-3" state={state}>
        <HiddenFields
          values={{
            shown_date: holiday.holiday_date,
            shown_name: holiday.name,
          }}
        />
        <CheckboxField id={`${id}-sure`} name="sure">
          Yes, remove {holiday.name} for every organisation
        </CheckboxField>
        <div>
          <Button className="min-h-11" type="submit" variant="destructive">
            {pending ? "Removing…" : "Remove holiday"}
          </Button>
        </div>
        <SetupMessage state={state} />
      </AccountForm>
    </section>
  );
}
