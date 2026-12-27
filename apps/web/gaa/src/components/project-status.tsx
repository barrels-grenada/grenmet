import { CalendarRange, CircleCheck, ClipboardList } from "lucide-react";
import type { PROJECT_STATUSES } from "@/lib/content-schema";

const STATUS = {
  completed: { label: "Completed in", icon: CircleCheck },
  // Never "under way": the site cannot know what happened since.
  planned: { label: "Plan from", icon: ClipboardList },
  "long-term": { label: "Long-term plan", icon: CalendarRange },
} as const satisfies Record<(typeof PROJECT_STATUSES)[number], unknown>;

export function ProjectStatus({
  status,
  year,
}: {
  readonly status: (typeof PROJECT_STATUSES)[number];
  readonly year?: number | undefined;
}) {
  const { label, icon: Icon } = STATUS[status];
  return (
    <p className="text-gaa-navy flex h-7 items-center gap-2 self-start text-sm font-semibold">
      <Icon aria-hidden="true" className="size-5 shrink-0" />
      {year ? `${label} ${year}` : label}
    </p>
  );
}
