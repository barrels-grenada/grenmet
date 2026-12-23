import { CalendarRange, CircleCheck, HardHat } from "lucide-react";
import type { PROJECT_STATUSES } from "@/lib/content-schema";

const STATUS = {
  "under-way": { label: "Under way", icon: HardHat },
  completed: { label: "Completed", icon: CircleCheck },
  plan: { label: "Long-term plan", icon: CalendarRange },
} as const satisfies Record<(typeof PROJECT_STATUSES)[number], unknown>;

export function ProjectStatus({
  status,
}: {
  readonly status: (typeof PROJECT_STATUSES)[number];
}) {
  const { label, icon: Icon } = STATUS[status];
  return (
    <p className="text-gaa-navy flex items-center gap-2 text-sm font-semibold">
      <Icon aria-hidden="true" className="size-5 shrink-0" />
      {label}
    </p>
  );
}
