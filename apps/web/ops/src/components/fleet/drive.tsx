import type { VehiclePublic } from "@barrelsgd/api-client";
import { Ban, CircleCheck, ClipboardCheck, Wrench } from "lucide-react";
import { DRIVE_WORDS, REASON_WORDS } from "@/lib/fleet/words";
import { when } from "@/lib/report-format";

const ICONS = { check_first: ClipboardCheck, no: Ban, yes: CircleCheck };

/** Whether the vehicle may be driven now and why, in words with an icon. */
export function Drive({ vehicle }: Readonly<{ vehicle: VehiclePublic }>) {
  const Icon = ICONS[vehicle.drive];
  // "Check first" already says that today's check is missing.
  const reasons = vehicle.reasons.filter(
    (reason) => vehicle.drive === "no" && reason !== "not_checked_today"
  );
  return (
    <div className="space-y-1">
      <p className="inline-flex items-center gap-1.5 font-semibold">
        <Icon aria-hidden="true" className="size-5" />
        {DRIVE_WORDS[vehicle.drive]}
      </p>
      {reasons.length > 0 ? (
        <p>{reasons.map((reason) => REASON_WORDS[reason]).join(". ")}.</p>
      ) : null}
      {vehicle.blocked_reason ? (
        <p className="break-words whitespace-pre-wrap">
          {vehicle.blocked_reason}
          {vehicle.blocked_at ? ` (${when(vehicle.blocked_at)})` : ""}
        </p>
      ) : null}
      {vehicle.checked_at ? (
        <p className="text-muted-foreground">
          Checked {when(vehicle.checked_at)}
          {vehicle.checked_by_name ? ` by ${vehicle.checked_by_name}` : ""}
          {vehicle.result === "faults" ? ", with small faults" : ""}
        </p>
      ) : null}
      {vehicle.service_overdue ? (
        <p className="inline-flex items-center gap-1.5">
          <Wrench aria-hidden="true" className="size-4" />
          The service is overdue
        </p>
      ) : null}
    </div>
  );
}
