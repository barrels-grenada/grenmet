import { cn } from "@barrelsgd/ui/lib/utils";
import type { LucideIcon } from "lucide-react";
import { Check, Circle, Ellipsis, Minus, X } from "lucide-react";
import type { AreaStatus } from "@/lib/janitorial/today";
import { STATUS_LABELS } from "@/lib/janitorial/today";

// Sign and fill per state. Done is dark, so a good day turns dark and a red gap
// stands out; an area without a mark is the plan, not a fault.
const MARKS: Record<
  AreaStatus,
  { className: string; icon?: LucideIcon; sign?: string }
> = {
  done: {
    className: "border-foreground bg-foreground text-background",
    icon: Check,
  },
  due: { className: "border-input" },
  late: {
    className: "border-destructive bg-destructive text-destructive-foreground",
    sign: "!",
  },
  missed: {
    className: "border-destructive text-destructive border-2",
    icon: X,
  },
  not_planned: {
    className: "border-input text-muted-foreground border-dashed",
    icon: Minus,
  },
  under_way: {
    className: "border-foreground text-foreground border-2",
    icon: Circle,
  },
  unfinished: {
    className: "border-foreground text-foreground border-2",
    icon: Ellipsis,
  },
  unknown: { className: "border-foreground text-foreground", sign: "?" },
};

/** The sign of one area; always beside its word, so it is hidden from readers. */
export function AreaMark({
  className,
  status,
}: {
  className?: string;
  status: AreaStatus;
}) {
  const { className: look, icon: Icon, sign } = MARKS[status];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-sm border text-sm leading-none font-bold",
        look,
        className
      )}
      data-status={status}
    >
      {Icon ? (
        <Icon
          className={cn(
            "size-4",
            status === "under_way" && "size-2.5 fill-current"
          )}
          strokeWidth={3}
        />
      ) : (
        sign
      )}
    </span>
  );
}

/** One square per area, in the order of the building; the words stand beside it. */
export function AreaSquares({
  areas,
}: {
  areas: { areaId: number; status: AreaStatus }[];
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {areas.map((area) => (
        <AreaMark key={area.areaId} status={area.status} />
      ))}
    </div>
  );
}

const LEGEND: AreaStatus[] = [
  "done",
  "under_way",
  "due",
  "late",
  "missed",
  "unfinished",
  "unknown",
  "not_planned",
];

/** The signs that are on the page now, each with its word. */
export function AreaLegend({ statuses }: { statuses: AreaStatus[] }) {
  const shown = LEGEND.filter((status) => statuses.includes(status));
  if (shown.length === 0) return null;
  return (
    <ul aria-label="Signs" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
      {shown.map((status) => (
        <li className="flex items-center gap-1.5" key={status}>
          <AreaMark status={status} />
          {STATUS_LABELS[status]}
        </li>
      ))}
    </ul>
  );
}
