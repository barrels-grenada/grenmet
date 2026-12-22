import type { CapDeliveryChannelPublic } from "@barrelsgd/api-client";
import { grenadaTime } from "@/components/desk/desk-panels";
import { RetryDeliveryButton } from "@/components/desk/retry-delivery-button";

export interface AlertDeliveryProps {
  alertId: string;
  /** `cap.delivery.retry`: show Retry on a failed channel. */
  canRetry?: boolean;
  /** One row per channel, as FastAPI returns them. `null` when the read failed. */
  channels: readonly CapDeliveryChannelPublic[] | null;
  /** The warning is no longer published: only its pictures can be drawn again. */
  picturesOnly?: boolean;
}

const PICTURE_CHANNELS = new Set(["social", "map"]);

const STATUS_WORDS: Record<CapDeliveryChannelPublic["status"], string> = {
  failed: "Failed",
  not_configured: "Not set up",
  not_queued: "Not sent",
  queued: "Waiting to send",
  running: "Sending",
  skipped: "Skipped",
  succeeded: "Delivered",
};

/**
 * Where this warning went, channel by channel. Read-only: it states what the
 * worker recorded and never claims a recipient got the message.
 */
export function AlertDelivery({
  alertId,
  canRetry = false,
  channels,
  picturesOnly = false,
}: AlertDeliveryProps) {
  return (
    <section
      aria-labelledby="alert-delivery-heading"
      className="bg-card space-y-3 rounded-xl border p-4"
    >
      <h2 className="font-semibold" id="alert-delivery-heading">
        Delivery by channel
      </h2>
      {channels === null ? (
        <p className="text-body-sm text-muted-foreground" role="status">
          Delivery status could not be loaded. This is not a statement that the
          warning was or was not delivered.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="text-body-sm w-full text-left">
            <thead>
              <tr>
                <th className="pr-3 pb-1 font-semibold" scope="col">
                  Channel
                </th>
                <th className="pr-3 pb-1 font-semibold" scope="col">
                  Status
                </th>
                <th className="pr-3 pb-1 font-semibold" scope="col">
                  Attempts
                </th>
                <th className="pr-3 pb-1 font-semibold" scope="col">
                  Last update
                </th>
                <th className="pr-3 pb-1 font-semibold" scope="col">
                  Last error
                </th>
                {canRetry ? (
                  <th className="pb-1 font-semibold" scope="col">
                    <span className="sr-only">Action</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {channels.map((channel) => (
                <tr className="border-border border-t" key={channel.key}>
                  <th className="py-1 pr-3 font-normal" scope="row">
                    {channel.label}
                  </th>
                  <td className="py-1 pr-3">{STATUS_WORDS[channel.status]}</td>
                  <td className="py-1 pr-3">{channel.attempts}</td>
                  <td className="py-1 pr-3">
                    {channel.updated_at ? grenadaTime(channel.updated_at) : "-"}
                  </td>
                  <td className="py-1 pr-3">
                    {channel.last_error_class ?? "-"}
                    {channel.next_retry_at ? (
                      <span className="block">
                        Retry after {grenadaTime(channel.next_retry_at)}
                      </span>
                    ) : null}
                  </td>
                  {canRetry ? (
                    <td className="py-1">
                      {channel.status === "failed" &&
                      (!picturesOnly || PICTURE_CHANNELS.has(channel.key)) ? (
                        <RetryDeliveryButton
                          alertId={alertId}
                          channel={channel.key}
                          label={channel.label}
                        />
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
