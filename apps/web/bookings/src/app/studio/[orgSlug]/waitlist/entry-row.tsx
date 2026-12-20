import type { BookingWaitlistEntry } from "@barrelsgd/api-client";
import { formatDateTime } from "@barrelsgd/bookings-web/lib/booking-format";
import type { WaitlistWindow } from "@barrelsgd/bookings-web/lib/waitlist";
import { WAITLIST_WINDOW_LABELS } from "@barrelsgd/bookings-web/lib/waitlist";
import { RemoveWaitlistEntry } from "./remove-entry";

const STATUS_LABELS: Record<string, string> = {
  active: "Waiting",
  booked: "Booked",
  expired: "Expired",
  left: "Left the waitlist",
  removed: "Removed by the business",
};

/** How many notices were queued, in words for the staff list. */
function noticesLine(count: number, lastSent: string | null): string {
  const queued =
    count === 0
      ? "No notices queued"
      : `${count} ${count === 1 ? "notice" : "notices"} queued`;
  return lastSent ? `${queued}, last sent ${lastSent}` : queued;
}

/** One person on the waitlist: who, when, what they want, and where they stand. */
export function EntryRow({
  editable,
  entry,
  orgSlug,
  providerName,
  timeZone,
}: {
  editable: boolean;
  entry: BookingWaitlistEntry;
  orgSlug: string;
  providerName: string;
  timeZone: string;
}) {
  const name = entry.customer_name ?? "Customer";
  const window =
    WAITLIST_WINDOW_LABELS[entry.window as WaitlistWindow] ?? entry.window;
  const lastSent = entry.notified_at
    ? formatDateTime(entry.notified_at, timeZone)
    : null;
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">{name}</p>
        <p className="text-muted-foreground text-sm">
          {STATUS_LABELS[entry.status] ?? entry.status}
        </p>
      </div>
      <p className="text-sm">
        {entry.customer_email}
        {entry.customer_phone ? ` · ${entry.customer_phone}` : ""}
      </p>
      <p className="text-muted-foreground text-sm">
        {`${window} · ${providerName} · joined ${formatDateTime(entry.created_at, timeZone)}`}
      </p>
      <p className="text-sm">{noticesLine(entry.notify_count, lastSent)}</p>
      {editable && entry.status === "active" ? (
        <RemoveWaitlistEntry entryId={entry.id} name={name} orgSlug={orgSlug} />
      ) : null}
    </li>
  );
}
