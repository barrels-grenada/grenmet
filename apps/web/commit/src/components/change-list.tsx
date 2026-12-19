import { cn } from "@barrelsgd/ui/lib/utils";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  AppBadge,
  AvailabilityBadge,
  BreakingBadge,
} from "@/components/entries";
import type { ChangeEntry } from "@/lib/changes";
import { CHANGE_TYPE_LABELS } from "@/lib/changes";
import { pullRequestUrl } from "@/lib/github";
import { PULL_REFERENCE } from "@/lib/pull-links";
import { groupByMonth, releasePath } from "@/lib/releases";

// Pure markup (no hooks), used by the client filter component and by the
// server-rendered per-app pages.

const linkClass =
  "font-medium text-sky-700 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:text-sky-300";

/** Entry text with `#1234` turned into a link to the pull request. */
function textWithLinks(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(PULL_REFERENCE)) {
    nodes.push(text.slice(last, match.index));
    nodes.push(
      <a
        className={linkClass}
        href={pullRequestUrl(match[2] as string)}
        key={match.index}
      >
        {match[0]}
      </a>
    );
    last = match.index + match[0].length;
  }
  nodes.push(text.slice(last));
  return nodes;
}

function TypeBadge({ type }: { type: ChangeEntry["type"] }) {
  if (type === "breaking") {
    return <BreakingBadge />;
  }
  return (
    <span className="text-2xs/5 inline-flex items-center rounded-full px-2 font-medium text-gray-600 ring-1 ring-gray-950/15 ring-inset dark:text-gray-300 dark:ring-white/20">
      {CHANGE_TYPE_LABELS[type]}
    </span>
  );
}

function ChangeItem({ entry }: { entry: ChangeEntry }) {
  return (
    <li className="py-3">
      <p className="flex flex-wrap items-center gap-1">
        <TypeBadge type={entry.type} />
        {entry.app ? <AppBadge app={entry.app} /> : null}
        {entry.status ? <AvailabilityBadge status={entry.status} /> : null}
        <Link
          className={cn("text-2xs/5 ml-1", linkClass)}
          href={releasePath(entry.slug) as Route}
        >
          {entry.release ? `v${entry.release}` : entry.date}
        </Link>
      </p>
      <p className="mt-1 text-sm/6 text-gray-700 dark:text-gray-300">
        {textWithLinks(entry.text)}
      </p>
    </li>
  );
}

/** Entries (newest first) month by month. */
export function ChangeList({ entries }: { entries: readonly ChangeEntry[] }) {
  return (
    <div>
      {groupByMonth(entries).map((group) => (
        <section className="mt-8" key={group.month}>
          <h2 className="font-display text-xl/8 font-semibold text-gray-900 dark:text-white">
            {group.label}
          </h2>
          <ul className="mt-2 divide-y divide-gray-950/10 dark:divide-white/10">
            {group.posts.map((entry) => (
              <ChangeItem entry={entry} key={entry.id} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
