import type { Route } from "next";
import Link from "next/link";

const TABS = [
  { id: "records", label: "Records", path: "" },
  { id: "matrix", label: "Who needs what", path: "/matrix" },
  { id: "requirements", label: "Required training", path: "/requirements" },
] as const;

/** The three training pages, as plain links. */
export function TrainingTabs({
  current,
  orgSlug,
}: {
  current: (typeof TABS)[number]["id"];
  orgSlug: string;
}) {
  return (
    <nav aria-label="Training pages" className="border-border border-b">
      <ul className="-mb-px flex gap-4 overflow-x-auto">
        {TABS.map((tab) => (
          <li key={tab.id}>
            <Link
              aria-current={tab.id === current ? "page" : undefined}
              className="text-muted-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground inline-flex min-h-11 items-center border-b-2 border-transparent text-sm font-medium whitespace-nowrap"
              href={`/${orgSlug}/training${tab.path}` as Route}
            >
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
