"use client";

import type { BookingProfilePublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { useActionState } from "react";
import { saveProfileAction } from "@/app/studio/[orgSlug]/settings/actions";
import {
  REMINDER_LEAD_CHOICES,
  REMINDER_LEAD_DEFAULT,
} from "@/lib/reminder-lead";
import type { ProfileState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";
import { useHydrated } from "@/lib/use-hydrated";
import {
  keepTyped,
  SELECT,
  SettingsField,
  SettingsResult,
} from "./settings-ui";

/**
 * When the customer's reminder email goes out before an appointment: 2, 12, 24
 * or 48 hours. Its own form and Save button; the profile save keeps every
 * other field.
 */
export function ReminderForm({
  orgSlug,
  profile,
}: {
  orgSlug: string;
  profile: BookingProfilePublic;
}) {
  const [state, formAction, pending] = useActionState<ProfileState, FormData>(
    saveProfileAction.bind(null, orgSlug),
    IDLE
  );
  const hydrated = useHydrated();
  return (
    <form className="space-y-3" onSubmit={keepTyped(formAction)}>
      <input name="section" type="hidden" value="reminders" />
      <fieldset className="border-border space-y-2 border-t pt-4">
        <legend className="pt-4 font-medium">Appointment reminders</legend>
        <SettingsField
          hint="Customers get one reminder email before each confirmed or requested booking. A booking that was already reminded is not reminded again when you change this."
          id="reminder-lead"
          label="Reminder"
        >
          {(describedBy) => (
            <NativeSelect
              aria-describedby={describedBy}
              className={`${SELECT} max-w-xs`}
              defaultValue={String(
                profile.reminder_lead_hours ?? REMINDER_LEAD_DEFAULT
              )}
              id="reminder-lead"
              name="reminderLeadHours"
            >
              {REMINDER_LEAD_CHOICES.map((option) => (
                <NativeSelectOption
                  key={option.value}
                  value={String(option.value)}
                >
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </SettingsField>
      </fieldset>
      <SettingsResult pending={pending} state={state} />
      <Button
        className="min-h-11 w-full sm:w-auto"
        disabled={pending || !hydrated}
        size="touch"
        type="submit"
      >
        {pending ? "Saving..." : "Save reminder"}
      </Button>
    </form>
  );
}
