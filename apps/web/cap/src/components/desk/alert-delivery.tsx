import type {
  CapAlertPublic,
  CapDeliveryChannelPublic,
} from "@barrelsgd/api-client";
import { grenadaTime } from "@/components/desk/desk-panels";
import { RetryDeliveryButton } from "@/components/desk/retry-delivery-button";

type Reach = Pick<
  CapAlertPublic,
  "info" | "lifecycle_state" | "msg_type" | "scope" | "status"
>;

export interface AlertDeliveryProps {
  /** What the warning is, so a drill's public feed row is worded truthfully. */
  alert?: Reach;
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
 * The website lists a part from its publication to its end, before its start
 * under "Alerts that start later" (`select_public_warnings`). One without an end
 * stays; the API ends a warning later, in a sweep.
 */
function drillWords(alert: Reach): string {
  const now = Date.now();
  const left = (alert.info ?? []).filter(
    (part) => !part.expires || Date.parse(part.expires) > now
  );
  if (alert.lifecycle_state !== "PUBLISHED" || left.length === 0) {
    return "No longer on the website";
  }
  const start = Math.min(
    ...left.map((part) => (part.effective ? Date.parse(part.effective) : now))
  );
  return start > now
    ? `On the website now, marked as a drill; starts ${grenadaTime(new Date(start).toISOString())}`
    : "On the website, marked as a drill";
}

/**
 * The API marks the public feed "succeeded" once any warning is published. The
 * feeds carry only scope Public, and the CAP feeds Actual only; of the rest, the weather website shows a public
 * Exercise or Test while it is published, labelled as such
 * (`WARNINGS_FEED_STATUSES` in src/cap/public_queries.py).
 */
function publicFeedWords(alert: Reach): string {
  if (alert.scope !== "Public") return "Not published to the public";
  if (alert.status === "Actual") return STATUS_WORDS.succeeded;
  const listed =
    (alert.status === "Exercise" || alert.status === "Test") &&
    (alert.msg_type === "Alert" || alert.msg_type === "Update");
  return listed ? drillWords(alert) : "Not on the website";
}

const MAIL_OUTCOMES = ["accepted", "failed", "waiting", "skipped"] as const;

function statusWords(
  channel: CapDeliveryChannelPublic,
  alert: Reach | undefined
): string {
  if (channel.key === "email" && channel.status === "succeeded") {
    const { recipients } = channel;
    // The numbers go after 90 days. An answer without the field is from an older API.
    if (recipients === null) return "Result no longer kept";
    if (recipients)
      return MAIL_OUTCOMES.some((key) => recipients[key] > 0)
        ? "Sent"
        : "No subscribers";
  }
  return channel.key === "public_feed" &&
    channel.status === "succeeded" &&
    alert
    ? publicFeedWords(alert)
    : STATUS_WORDS[channel.status];
}

function MailCounts({
  counts,
}: {
  counts: NonNullable<CapDeliveryChannelPublic["recipients"]>;
}) {
  const words = MAIL_OUTCOMES.filter((key) => counts[key] > 0)
    .map((key) => `${counts[key]} ${key}`)
    .join(", ");
  if (!words) return null;
  return (
    <span className="block tabular-nums">
      {words}
      {counts.accepted > 0 ? (
        <span className="sr-only"> Accepted by the mail service.</span>
      ) : null}
    </span>
  );
}

/**
 * Where this warning went, channel by channel. Read-only: it states what the
 * worker recorded and never claims a recipient got the message.
 */
export function AlertDelivery({
  alert,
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
                  <td className="py-1 pr-3">
                    {statusWords(channel, alert)}
                    {channel.key === "email" && channel.recipients ? (
                      <MailCounts counts={channel.recipients} />
                    ) : null}
                  </td>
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
                      !channel.recipients &&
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
