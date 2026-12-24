import type { TenancyPublic } from "@barrelsgd/api-client";
import { CircleCheck, CircleX, Pencil, TriangleAlert } from "lucide-react";
import { grenadaToday } from "@/lib/log-day";
import { longDay } from "@/lib/report-format";
import { overdue, STATUS_WORDS } from "@/lib/tenancies/words";

const ICONS = {
  active: CircleCheck,
  draft: Pencil,
  ended: CircleX,
  ending: TriangleAlert,
};

/** The state in words with an icon, and the period. */
export function LeaseState({ lease }: Readonly<{ lease: TenancyPublic }>) {
  const Icon = ICONS[lease.status];
  return (
    <div className="space-y-1">
      <p className="flex items-center gap-1.5 font-semibold">
        <Icon aria-hidden="true" className="size-5 shrink-0" />
        {STATUS_WORDS[lease.status]}
      </p>
      <p>
        {longDay(lease.start_date)} to {longDay(lease.end_date)}
      </p>
      {overdue(lease, grenadaToday()) ? (
        <p className="flex items-center gap-1.5">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          The end date has passed and nobody ended it.
        </p>
      ) : null}
    </div>
  );
}
