"use client";

import type { NotificationPreferencePublic } from "@barrelsgd/api-client";
import { useNotificationsUpdateNotificationPreferences } from "@barrelsgd/api-client";
import { Switch } from "@barrelsgd/ui/components/ui/switch";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { ensureSameOriginApiClient } from "@/lib/api-client-setup";
import type { PreferenceChannel } from "@/lib/notification-preferences";
import {
  preferenceErrorMessage,
  shouldReportPreferenceError,
} from "@/lib/notification-preferences";
import { createPanelQueryClient } from "@/lib/query-client";
import { reportError } from "@/lib/report-error";

// The browser calls /api/v1/* on this host; the proxy adds the session token.
ensureSameOriginApiClient();

interface Notice {
  readonly text: string;
  readonly tone: "error" | "success";
}

interface PanelProps {
  readonly initialPreferences: readonly NotificationPreferencePublic[];
}

const CHANNEL_NAMES: Record<PreferenceChannel, string> = {
  bell_enabled: "Bell",
  email_enabled: "Email",
};

function ChannelSwitch({
  channel,
  disabled,
  onChange,
  preference,
}: {
  readonly channel: PreferenceChannel;
  readonly disabled: boolean;
  readonly onChange: (channel: PreferenceChannel, enabled: boolean) => void;
  readonly preference: NotificationPreferencePublic;
}) {
  const mutable =
    channel === "bell_enabled"
      ? preference.bell_mutable !== false
      : preference.email_mutable;
  const checked = Boolean(preference[channel]);
  const name = CHANNEL_NAMES[channel];
  return (
    <span className="flex min-h-11 items-center gap-2 text-sm">
      <span aria-hidden="true" className="text-muted-foreground w-10">
        {name}
      </span>
      <Switch
        aria-label={`${name}: ${preference.label}`}
        checked={checked}
        disabled={disabled || !mutable}
        onCheckedChange={(next) => onChange(channel, next)}
      />
    </span>
  );
}

function PreferencesList({ initialPreferences }: PanelProps) {
  const [preferences, setPreferences] =
    useState<readonly NotificationPreferencePublic[]>(initialPreferences);
  const [notice, setNotice] = useState<Notice | null>(null);
  const update = useNotificationsUpdateNotificationPreferences();

  async function onChange(
    preference: NotificationPreferencePublic,
    channel: PreferenceChannel,
    enabled: boolean
  ) {
    setNotice(null);
    try {
      const saved = await update.mutateAsync({
        body: [{ event_key: preference.event_key, [channel]: enabled }],
      });
      setPreferences(saved);
      const name = CHANNEL_NAMES[channel].toLowerCase();
      setNotice({
        tone: "success",
        text: `Saved. ${preference.label}: ${name} ${enabled ? "on" : "off"}.`,
      });
    } catch (error) {
      if (shouldReportPreferenceError(error)) {
        reportError(error, "account-notification-preferences");
      }
      setNotice({ tone: "error", text: preferenceErrorMessage(error) });
    }
  }

  if (preferences.length === 0) {
    return (
      <p className="border-border text-muted-foreground rounded-3xl border px-5 py-4 text-sm">
        There are no notifications to choose from yet. When an app you use
        starts sending them, they appear here.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Reserved height so the list does not move when a notice appears. */}
      <div className="min-h-6" data-testid="preferences-notice">
        {update.isPending ? (
          <p className="text-muted-foreground text-sm" role="status">
            Saving…
          </p>
        ) : null}
        {!update.isPending && notice ? (
          <p
            className={
              notice.tone === "error" ? "text-destructive text-sm" : "text-sm"
            }
            role={notice.tone === "error" ? "alert" : "status"}
          >
            {notice.text}
          </p>
        ) : null}
      </div>
      <ul className="border-border bg-card divide-border divide-y overflow-hidden rounded-3xl border">
        {preferences.map((preference) => (
          <li
            className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
            key={preference.event_key}
          >
            <div className="min-w-0 space-y-0.5">
              <p className="text-foreground text-sm font-medium">
                {preference.label}
                {preference.urgent ? (
                  <span className="bg-muted text-foreground ml-2 rounded-full px-2 py-0.5 text-xs font-medium">
                    Urgent
                  </span>
                ) : null}
              </p>
              <p className="text-muted-foreground text-sm">
                {preference.description}
              </p>
              {preference.urgent || !preference.email_mutable ? (
                <p className="text-muted-foreground text-xs">
                  {preference.urgent
                    ? "Urgent notifications always appear under the bell."
                    : "This one is always emailed, so nothing waits on you unseen."}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-6">
              <ChannelSwitch
                channel="bell_enabled"
                disabled={update.isPending}
                onChange={(channel, enabled) =>
                  onChange(preference, channel, enabled)
                }
                preference={preference}
              />
              <ChannelSwitch
                channel="email_enabled"
                disabled={update.isPending}
                onChange={(channel, enabled) =>
                  onChange(preference, channel, enabled)
                }
                preference={preference}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Per notification, the bell and the email, each a switch that saves at once.
 * The panel owns its client cache: only the mutation uses it (no polling).
 */
export function NotificationPreferencesPanel(props: PanelProps) {
  const [client] = useState(createPanelQueryClient);
  return (
    <QueryClientProvider client={client}>
      <PreferencesList {...props} />
    </QueryClientProvider>
  );
}
