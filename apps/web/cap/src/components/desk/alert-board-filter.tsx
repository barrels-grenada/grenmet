"use client";

import type { CapAlertPublic, CapLifecycleState } from "@barrelsgd/api-client";
import { WARNING_LEVEL_SURFACE } from "@barrelsgd/gms/warning-levels";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import type { Route } from "next";
import Link from "next/link";
import { useId, useState } from "react";
import { AlertBadges, grenadaTime } from "@/components/desk/desk-panels";
import { cardSeverity } from "@/lib/desk/board";
import type {
  BoardFilter,
  BoardSection,
  CardMark,
} from "@/lib/desk/board-filter";
import {
  ALL_STATES,
  REVIEW_PENDING,
  reviewPendingCount,
  visibleSections,
} from "@/lib/desk/board-filter";

const CHIP_LABEL: Record<CapLifecycleState, string> = {
  APPROVED: "Approved",
  CANCELLED: "Cancelled",
  DRAFT: "Drafts",
  EXPIRED: "Ended",
  PUBLISHED: "In effect",
  SUBMITTED: "Awaiting approval",
};

const CHIP_STATES: readonly CapLifecycleState[] = [
  "DRAFT",
  "SUBMITTED",
  "APPROVED",
  "PUBLISHED",
  "EXPIRED",
];

/** One warning card: headline, event, the issued colour in words, expiry. */
function AlertCard({
  alert,
  mark,
}: {
  alert: CapAlertPublic;
  mark?: CardMark;
}) {
  if (mark?.loneCancel) return <LoneCancelCard alert={alert} />;
  if (mark?.awaitingReview) return <PendingCancelCard alert={alert} />;
  const info = alert.info?.[0];
  const severity = cardSeverity(alert);
  return (
    <li className="bg-card space-y-2 rounded-lg border p-3 shadow-xs">
      <Link
        className="text-info block font-medium break-words hover:underline"
        href={`/desk/alerts/${alert.id}` as Route}
      >
        {info?.headline ?? alert.identifier}
      </Link>
      <p className="text-caption text-muted-foreground">
        {info?.event ?? "No event"}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={`text-caption rounded-full px-2 py-0.5 font-medium ${WARNING_LEVEL_SURFACE[severity.level]}`}
        >
          {severity.words}
        </span>
        <span className="text-caption text-muted-foreground">
          Expires {grenadaTime(info?.expires)}
        </span>
      </div>
      {mark?.startsAt ? (
        <p className="text-body-sm font-semibold">
          Not in effect now. Starts {grenadaTime(mark.startsAt)}
        </p>
      ) : null}
      {mark?.expired ? (
        <p className="text-destructive text-body-sm font-semibold">
          Expired, not published
        </p>
      ) : null}
      {mark?.cancelled ? (
        <p className="text-body-sm">
          <span className="font-medium">
            Cancelled {grenadaTime(mark.cancelled.at)}
          </span>
          {" · "}
          <Link
            className="text-info inline-flex min-h-11 items-center underline"
            href={`/desk/alerts/${mark.cancelled.messageId}` as Route}
          >
            Cancel message
          </Link>
        </p>
      ) : null}
      <AlertBadges alert={alert} />
    </li>
  );
}

/** A Cancel message by itself has no headline, colour or end time to show. */
function LoneCancelCard({ alert }: { alert: CapAlertPublic }) {
  return (
    <li className="bg-card space-y-2 rounded-lg border p-3 shadow-xs">
      <Link
        className="text-info block font-medium hover:underline"
        href={`/desk/alerts/${alert.id}` as Route}
      >
        Cancel message without its warning
      </Link>
      <p className="text-body-sm">No ended warning on this board matches it.</p>
      <p className="text-caption text-muted-foreground break-all">
        Sent {grenadaTime(alert.sent)} · {alert.identifier}
      </p>
      <AlertBadges alert={alert} />
    </li>
  );
}

/** A Cancel message gets its own card while it waits for a review. */
function PendingCancelCard({ alert }: { alert: CapAlertPublic }) {
  return (
    <li className="bg-card space-y-2 rounded-lg border p-3 shadow-xs">
      <Link
        className="text-info block font-medium hover:underline"
        href={`/desk/alerts/${alert.id}` as Route}
      >
        Cancel message awaiting review
      </Link>
      <p className="text-caption text-muted-foreground break-all">
        Sent {grenadaTime(alert.sent)} · {alert.identifier}
      </p>
      <AlertBadges alert={alert} />
    </li>
  );
}

/** Filter chips are at least 44 px tall (touch target), wider than the sm default. */
const CHIP = "h-11 min-h-11 px-3";

/**
 * The board's sections with a state filter and a text search. Both work on
 * the alerts already loaded on the server; nothing is fetched again. Chips
 * show how many alerts each stage holds, so an empty chip is visibly empty.
 */
export function AlertBoardFilter({
  reviewPendingTotal = null,
  sections,
}: {
  /** The server's count of warnings awaiting review; null counts the loaded ones. */
  reviewPendingTotal?: number | null;
  sections: readonly BoardSection[];
}) {
  const [filter, setFilter] = useState<BoardFilter>(ALL_STATES);
  const [query, setQuery] = useState("");
  const searchId = useId();
  const shown = visibleSections(sections, filter, query);
  const unseen = (reviewPendingTotal ?? 0) - reviewPendingCount(sections);
  let filterLabel: string | null = null;
  if (filter === REVIEW_PENDING) filterLabel = "Review pending";
  else if (filter !== ALL_STATES) filterLabel = CHIP_LABEL[filter];

  return (
    <div className="space-y-4">
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">Filter by stage</legend>
        <Button
          aria-pressed={filter === ALL_STATES}
          className={CHIP}
          onClick={() => setFilter(ALL_STATES)}
          size="sm"
          type="button"
          variant={filter === ALL_STATES ? "default" : "outline"}
        >
          All
        </Button>
        {CHIP_STATES.map((state) => {
          const count = countIn(sections, state) ?? 0;
          return (
            <Button
              aria-pressed={filter === state}
              className={CHIP}
              key={state}
              onClick={() => setFilter(filter === state ? ALL_STATES : state)}
              size="sm"
              type="button"
              variant={filter === state ? "default" : "outline"}
            >
              {CHIP_LABEL[state]} ({count})
            </Button>
          );
        })}
        <Button
          aria-pressed={filter === REVIEW_PENDING}
          className={CHIP}
          onClick={() =>
            setFilter(filter === REVIEW_PENDING ? ALL_STATES : REVIEW_PENDING)
          }
          size="sm"
          type="button"
          variant={filter === REVIEW_PENDING ? "default" : "outline"}
        >
          Review pending ({reviewPendingTotal ?? reviewPendingCount(sections)})
        </Button>
      </fieldset>
      <div className="space-y-2">
        <Label htmlFor={searchId}>Search headline or identifier</Label>
        <Input
          id={searchId}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="For example: rain, or gms-rain"
          type="search"
          value={query}
        />
      </div>
      {filterLabel ? (
        <p className="text-body-sm text-muted-foreground" role="status">
          Showing {filterLabel} only.{" "}
          {filter === REVIEW_PENDING && unseen > 0
            ? `${unseen} more could not be shown on this board. `
            : null}
          <button
            className="text-info inline-flex min-h-11 items-center underline"
            onClick={() => setFilter(ALL_STATES)}
            type="button"
          >
            Show every stage
          </button>
        </p>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        {shown.map((section) => (
          <section
            aria-labelledby={`${searchId}-${section.state}`}
            className="bg-muted/50 rounded-xl p-3"
            key={section.state}
          >
            <div className="mb-3 px-1">
              <h2
                className="text-sm font-semibold"
                id={`${searchId}-${section.state}`}
              >
                <span>
                  {section.title}{" "}
                  <span className="text-foreground/80 tabular-nums">
                    ({section.alerts.length})
                  </span>
                </span>
              </h2>
              {section.hint ? (
                <p className="text-caption text-foreground/80">
                  {section.hint}
                </p>
              ) : null}
              {section.note ? (
                <p className="text-caption text-warning-soft-foreground bg-warning-soft rounded-md px-2 py-1">
                  {section.note}
                </p>
              ) : null}
            </div>
            {section.alerts.length === 0 ? (
              <p className="text-body-sm text-foreground/80 px-1 py-2">
                {(countIn(sections, section.state) ?? 0) > 0
                  ? "No alerts in this stage match the search."
                  : section.empty}
              </p>
            ) : (
              <ul className="space-y-2">
                {section.alerts.map((alert) => (
                  <AlertCard
                    alert={alert}
                    key={alert.id}
                    mark={section.marks?.[alert.id]}
                  />
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

/** How many alerts a stage holds before any search, or null if it is absent. */
function countIn(
  sections: readonly BoardSection[],
  state: CapLifecycleState
): number | null {
  return sections.find((item) => item.state === state)?.alerts.length ?? null;
}
