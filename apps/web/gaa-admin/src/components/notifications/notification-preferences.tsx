"use client";

import {
  notificationsGetNotificationPreferencesQueryKey,
  useNotificationsGetNotificationPreferences,
  useNotificationsUpdateNotificationPreferences,
  usePushVapidPublicKey,
} from "@barrelsgd/api-client";
import { Switch } from "@barrelsgd/ui/components/ui/switch";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { failureText } from "@/lib/page-account";

import { DeviceAlerts } from "./device-alerts";

/** Urgent events always reach the bell and any enabled browsers. */
export function NotificationPreferences() {
  const config = usePushVapidPublicKey();
  const key = config.data?.enabled && config.data.public_key;
  const queryClient = useQueryClient();
  const query = useNotificationsGetNotificationPreferences();
  const update = useNotificationsUpdateNotificationPreferences();

  async function toggle(
    eventKey: string,
    channel: "bell_enabled" | "email_enabled" | "push_enabled",
    enabled: boolean
  ) {
    try {
      const saved = await update.mutateAsync({
        body: [{ event_key: eventKey, [channel]: enabled }],
      });
      queryClient.setQueryData(
        notificationsGetNotificationPreferencesQueryKey(),
        saved
      );
    } catch (error) {
      toast.error(failureText(error, "Could not save preference"));
    }
  }

  if (query.isLoading) {
    return <p className="text-muted-foreground text-sm">Loading…</p>;
  }
  if (query.isError || !query.data) {
    return (
      <p className="text-destructive text-sm">
        Notification preferences could not be loaded.
      </p>
    );
  }
  return (
    <div className="border-border flex flex-col gap-4 rounded-xl border p-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-medium">Notifications</h2>
        <p className="text-muted-foreground text-sm">
          Choose how you hear about each event. Urgent notifications always
          appear under the bell, and approval requests are always emailed so
          nothing waits on you unseen. Repeats of the same notification are
          grouped into one.
        </p>
      </div>
      {key && <DeviceAlerts publicKey={key} />}
      <ul className="divide-border flex flex-col divide-y">
        {query.data.map((preference) => (
          <li
            className="flex flex-col gap-3 py-3 md:flex-row md:items-center md:justify-between"
            key={preference.event_key}
          >
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">
                {preference.label}
                {preference.urgent ? (
                  <span className="bg-destructive/10 text-destructive ml-2 rounded px-1.5 py-0.5 text-xs font-normal">
                    Urgent
                  </span>
                ) : null}
              </span>
              <span className="text-muted-foreground text-sm">
                {preference.description}
              </span>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-3">
              <div className="flex items-center gap-2 text-sm">
                <span aria-hidden>Bell</span>
                <Switch
                  aria-label={`${preference.label}, bell`}
                  checked={preference.bell_enabled}
                  disabled={!preference.bell_mutable || update.isPending}
                  onCheckedChange={(checked) =>
                    toggle(preference.event_key, "bell_enabled", checked)
                  }
                />
              </div>
              <div className="flex items-center gap-2 text-sm">
                <span aria-hidden>Email</span>
                <Switch
                  aria-label={`${preference.label}, email`}
                  checked={preference.email_enabled}
                  disabled={!preference.email_mutable || update.isPending}
                  onCheckedChange={(checked) =>
                    toggle(preference.event_key, "email_enabled", checked)
                  }
                />
              </div>
              {key && (
                <div className="flex items-center gap-2 text-sm">
                  <span aria-hidden>Push</span>
                  <Switch
                    aria-label={`${preference.label}, push`}
                    checked={Boolean(
                      preference.urgent || preference.push_enabled
                    )}
                    disabled={preference.urgent || update.isPending}
                    onCheckedChange={(checked) =>
                      toggle(preference.event_key, "push_enabled", checked)
                    }
                  />
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
