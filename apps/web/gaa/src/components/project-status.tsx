import type { PROJECT_STATUSES } from "@/lib/content-schema";

const STATUS = {
  completed: { bare: "Completed", dated: "Completed in" },
  // Never "under way": the site cannot know what happened since.
  planned: { bare: "Planned", dated: "Planned in" },
  "long-term": { bare: "Long-term plan", dated: "Long-term plan," },
} as const satisfies Record<(typeof PROJECT_STATUSES)[number], unknown>;

export function ProjectStatus({
  status,
  year,
}: {
  readonly status: (typeof PROJECT_STATUSES)[number];
  readonly year?: number | undefined;
}) {
  const { bare, dated } = STATUS[status];
  return (
    <p className="text-lg font-bold">{year ? `${dated} ${year}` : bare}</p>
  );
}
