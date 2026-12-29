"use client";

import type {
  NotificationSettingPublic,
  NotificationSnoozePublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import {
  createSnoozeAction,
  endSnoozeAction,
} from "@/app/[orgSlug]/setup/notifications/snoozes/actions";
import { AccountForm } from "@/components/account-form";
import { SELECT_CLASS, SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import {
  SNOOZE_DURATIONS,
  SNOOZE_ENTITY_ID_MAX,
  SNOOZE_ENTITY_TYPE_MAX,
  SNOOZE_REASON_MAX,
} from "@/lib/snooze-durations";

/** Snooze a notification: a plain form with a server action, works with scripts off. */
export function AddSnoozeForm({
  events,
  orgSlug,
}: {
  events: NotificationSettingPublic[];
  orgSlug: string;
}) {
  const id = useId();
  // Urgent notifications can never be snoozed (#4207).
  const choices = events.filter((event) => event.snoozable);
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    createSnoozeAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="grid max-w-md gap-3" state={state}>
      <label htmlFor={`${id}-event`}>
        Notification
        <select
          className={SELECT_CLASS}
          id={`${id}-event`}
          name="event_key"
          required
        >
          {choices.map((event) => (
            <option key={event.event_key} value={event.event_key}>
              {event.label}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor={`${id}-hours`}>
        For how long
        <select
          className={SELECT_CLASS}
          defaultValue="24"
          id={`${id}-hours`}
          name="hours"
        >
          {SNOOZE_DURATIONS.map((item) => (
            <option key={item.hours} value={String(item.hours)}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor={`${id}-reason`}>
        Reason (optional)
        <Input
          autoComplete="off"
          id={`${id}-reason`}
          maxLength={SNOOZE_REASON_MAX}
          name="reason"
          placeholder="For example, planned maintenance"
        />
      </label>
      <details>
        <summary className="inline-flex min-h-11 cursor-pointer items-center">
          Only one item (advanced)
        </summary>
        <div className="grid gap-3">
          <label htmlFor={`${id}-type`}>
            Item type
            <Input
              autoComplete="off"
              id={`${id}-type`}
              maxLength={SNOOZE_ENTITY_TYPE_MAX}
              name="entity_type"
            />
          </label>
          <label htmlFor={`${id}-item`}>
            Item id
            <Input
              autoComplete="off"
              id={`${id}-item`}
              maxLength={SNOOZE_ENTITY_ID_MAX}
              name="entity_id"
            />
          </label>
          <p className="text-muted-foreground text-sm">
            Leave both empty to snooze the whole notification.
          </p>
        </div>
      </details>
      <div>
        <Button disabled={pending || choices.length === 0} type="submit">
          {pending ? "Snoozing…" : "Snooze"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** End one snooze early. */
export function EndSnoozeForm({
  label,
  orgSlug,
  snooze,
}: {
  label: string;
  orgSlug: string;
  snooze: NotificationSnoozePublic;
}) {
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    endSnoozeAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} state={state}>
      <input name="id" type="hidden" value={snooze.id} />
      <Button
        aria-label={`End snooze for ${label}`}
        disabled={pending}
        type="submit"
        variant="outline"
      >
        {pending ? "Ending…" : "End snooze"}
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
