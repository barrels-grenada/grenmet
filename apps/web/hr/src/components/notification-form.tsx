"use client";

import type { NotificationSettingPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useActionState, useId } from "react";
import { saveNotificationAction } from "@/app/[orgSlug]/setup/notifications/actions";
import { AccountForm } from "@/components/account-form";
import { CheckboxField, SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

const PARAM_LABEL = {
  escalate_after_days: "Escalate after (days)",
  expiry_days_before: "Remind before expiry (days, comma-separated)",
  remind_after_days: "Remind the approver after (days)",
} as const;

/** Edit one notification: a plain form with a server action, works with scripts off. */
export function NotificationForm({
  orgSlug,
  setting,
}: {
  orgSlug: string;
  setting: NotificationSettingPublic;
}) {
  const id = useId();
  const warning = setting.event_key === "aviationmet.warning_changed";
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    saveNotificationAction.bind(null, orgSlug, setting.event_key),
    SETUP_FORM_IDLE
  );
  const paramKeys = (
    Object.keys(PARAM_LABEL) as (keyof typeof PARAM_LABEL)[]
  ).filter((key) => {
    const value = setting.params[key];
    return value !== null && value !== undefined;
  });
  return (
    <AccountForm action={action} className="grid max-w-xl gap-3" state={state}>
      <p className="text-muted-foreground text-sm">
        Sent to: {setting.audience}. Keep wording to a summary: emails leave the
        portal. Variables you can use: {setting.variables.join(", ")}.
      </p>
      <CheckboxField
        defaultChecked={setting.enabled}
        id={`${id}-enabled`}
        name="enabled"
      >
        Send this notification
      </CheckboxField>
      {setting.email_mutable ? (
        <CheckboxField
          defaultChecked={setting.email_enabled}
          id={`${id}-email`}
          name="email"
        >
          Also send it by email
        </CheckboxField>
      ) : (
        <p className="text-muted-foreground text-sm">
          This one always goes by email as well as in the app.
        </p>
      )}
      <label htmlFor={`${id}-roles`}>
        Recipient roles (comma-separated)
        <Input
          aria-describedby={warning ? `${id}-roles-help` : undefined}
          defaultValue={setting.recipient_roles.join(", ")}
          id={`${id}-roles`}
          name="roles"
        />
      </label>
      {warning && (
        <p className="text-muted-foreground text-sm" id={`${id}-roles-help`}>
          Leave this blank to stop new warnings. Active members who got a
          warning still hear when it changes or ends, even without the role.
        </p>
      )}
      <label htmlFor={`${id}-title`}>
        Title
        <Input
          defaultValue={setting.title_template}
          id={`${id}-title`}
          maxLength={200}
          name="title"
          readOnly={setting.fixed_text}
        />
      </label>
      <label htmlFor={`${id}-body`}>
        Message
        <Textarea
          defaultValue={setting.body_template}
          id={`${id}-body`}
          maxLength={2000}
          name="body"
          readOnly={setting.fixed_text}
          rows={4}
        />
      </label>
      {paramKeys.map((key) => {
        const value = setting.params[key];
        return (
          <label htmlFor={`${id}-${key}`} key={key}>
            {PARAM_LABEL[key]}
            <Input
              defaultValue={
                Array.isArray(value) ? value.join(", ") : (value ?? "")
              }
              id={`${id}-${key}`}
              name={key}
              required
            />
          </label>
        );
      })}
      <div>
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Save notification"}
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
