"use client";

import type { OfficeRunView, RunBoard } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@barrelsgd/ui/components/ui/empty";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import type { RunSections } from "@/lib/transport/runs";
import {
  canChange,
  clock,
  dayLabel,
  directionText,
  driverText,
  grenadaDay,
  lastMarkedStop,
  lateness,
  leaves,
  minutesPastDeparture,
  minutesText,
  needsSomebody,
  quietMinutes,
  runHref,
  sectionRuns,
  startOf,
} from "@/lib/transport/runs";
import { DayPicker } from "./day-picker";
import { LostAssignmentList } from "./lost-assignments";
import { BusAccessNeeded, BusHeader } from "./portal";
import { HandledLine, HandleRun } from "./run-actions";
import {
  ACTION_SIZE,
  BehindNotice,
  CheckedLine,
  RunBadge,
  StopDots,
  UnconfirmedBadge,
} from "./run-parts";
import { SetDriver } from "./set-driver";
import type { LiveBoard } from "./use-run-board";
import { useCanDispatch, useRunBoard } from "./use-run-board";

/** How many later and ended runs show before the rest is asked for. */
const SHORT_LIST = 3;

/**
 * The runs of a day for the Transport office and the duty manager. `day` is
 * null for today. What needs a call comes first.
 */
export function BusRunBoard({
  day,
  first,
}: {
  day: string | null;
  first: RunBoard;
}) {
  const live = useRunBoard(day, first);
  const canDispatch = useCanDispatch();
  const lostId = useId();
  if (live.forbidden) {
    return <BusAccessNeeded />;
  }
  const { board } = live;
  const calls = board.runs.filter(
    (run) => run.standing === "late" && needsSomebody(run)
  ).length;
  return (
    <div className="@container space-y-6">
      <BusHeader
        actions={<DayPicker day={board.day} isToday={day === null} />}
        title={day === null ? "Staff bus today" : "Staff bus"}
      >
        <CheckedLine live={live} />
      </BusHeader>
      <BehindNotice live={live} />
      <p className="sr-only" role="status">
        {calls > 0 && !live.age.old
          ? `${calls} ${calls === 1 ? "run has" : "runs have"} not started and nobody is handling ${calls === 1 ? "it" : "them"}.`
          : ""}
      </p>
      {board.lostAssignments.length > 0 ? (
        <section
          aria-labelledby={lostId}
          className="bg-card border-destructive space-y-2 rounded-xl border p-4"
        >
          <h2 className="text-base font-semibold" id={lostId}>
            Runs without a bus in the new timetable,{" "}
            {board.lostAssignments.length}
          </h2>
          <p className="text-sm">
            Tell these drivers, and give them another run if they should drive.
            Where several buses leave at that time, choose the right one.
          </p>
          <LostAssignmentList items={board.lostAssignments} />
        </section>
      ) : null}
      {board.runs.length === 0 ? (
        <NoRuns day={board.day} />
      ) : (
        <Sections canDispatch={canDispatch} live={live} today={day === null} />
      )}
    </div>
  );
}

function NoRuns({ day }: { day: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h2>No buses on {dayLabel(day)}</h2>
        </EmptyTitle>
        <EmptyDescription>
          The timetable in force has no trips for this day.
        </EmptyDescription>
      </EmptyHeader>
      <Button
        nativeButton={false}
        render={<Link href="/bus/timetable" />}
        variant="outline"
      >
        View the timetable
      </Button>
    </Empty>
  );
}

function runKey(run: OfficeRunView): string {
  return `${run.serviceDate}-${run.tripId}`;
}

function Sections({
  canDispatch,
  live,
  today,
}: {
  canDispatch: boolean;
  live: LiveBoard;
  today: boolean;
}) {
  const sections = sectionRuns(live.board.runs);
  const past = !today && live.board.day < grenadaDay(live.now);
  const row = (run: OfficeRunView) => (
    <RunRow key={runKey(run)} live={live} past={past} run={run} />
  );
  const limit = today ? SHORT_LIST : Number.POSITIVE_INFINITY;
  return (
    <div className="space-y-6">
      {sections.call.length > 0 ? (
        <section aria-label="Not started on time" className="space-y-3">
          {sections.call.map((run) => (
            <CallCard
              canDispatch={canDispatch}
              key={runKey(run)}
              live={live}
              run={run}
            />
          ))}
        </section>
      ) : null}
      {today && !live.age.old ? (
        <AllIsWell now={live.now} sections={sections} />
      ) : null}
      <RunGroup row={row} runs={sections.missed} title="Missed" />
      <RunGroup
        row={row}
        runs={sections.underWay}
        title={past ? "Not ended" : "Under way"}
      />
      <RunGroup row={row} runs={sections.cancelled} title="Cancelled" />
      <RunGroup
        limit={limit}
        note={withoutDriver(sections.later)}
        row={row}
        runs={sections.later}
        title={today ? "Later" : "Planned"}
      />
      <RunGroup limit={limit} row={row} runs={sections.ended} title="Ended" />
      {sections.underWay.length + sections.ended.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          Each dot is a stop. Filled: marked by the driver. Dotted: not marked.
          Empty: still to come.
        </p>
      ) : null}
    </div>
  );
}

function withoutDriver(runs: readonly OfficeRunView[]): string | null {
  const count = runs.filter((run) => run.driverUserId === null).length;
  return count === 0 ? null : `${count} without a driver`;
}

/** A quiet screen says that it is quiet, and what comes next. */
function AllIsWell({ now, sections }: { now: number; sections: RunSections }) {
  const { call, ended, later, missed, underWay } = sections;
  if (call.length > 0 || missed.length > 0) return null;
  const next = later.find((run) => Date.parse(run.departsAt) > now);
  return (
    <div className="bg-secondary text-secondary-foreground rounded-lg px-4 py-3 text-sm">
      <h2 className="font-semibold">No calls needed</h2>
      <p>
        {underWay.length} under way, {ended.length} ended.{" "}
        {next
          ? `The next one leaves at ${clock(next.departsAt)}.`
          : "No more buses leave today."}
      </p>
    </div>
  );
}

function CallCard({
  canDispatch,
  live,
  run,
}: {
  canDispatch: boolean;
  live: LiveBoard;
  run: OfficeRunView;
}) {
  const time = leaves(run, live.board.day);
  const overdue = live.age.old ? null : minutesPastDeparture(run, live.now);
  const firstStop = run.stops[0]?.stopName;
  return (
    <article
      className={cn(
        "bg-card flex flex-col gap-4 rounded-xl border p-4 @2xl:flex-row @2xl:items-center @2xl:justify-between",
        !live.age.old &&
          needsSomebody(run) &&
          "border-destructive ring-destructive ring-1"
      )}
    >
      <div className="min-w-0 space-y-1 text-sm break-words">
        <p className="flex flex-wrap gap-2">
          <RunBadge old={live.age.old} past={false} run={run} />
          <UnconfirmedBadge run={run} />
        </p>
        <h2 className="text-base font-semibold">
          {time}, Route {run.routeNumber}, {run.routeName}, {directionText(run)}
        </h2>
        <p>
          {overdue === null ? "" : `${minutesText(overdue)} past its time. `}
          <span
            className={run.driverUserId === null ? "font-semibold" : undefined}
          >
            {driverText(run)}
          </span>
          {run.busLabel ? `, ${run.busLabel}` : ""}.
          {firstStop ? ` First stop ${firstStop}.` : ""}
        </p>
        {run.timetableStatus === "awaiting_confirmation" ? (
          <p>
            Its planned time is not confirmed, so it may leave at another time.
          </p>
        ) : null}
        <HandledLine now={live.now} run={run} />
      </div>
      <div className="flex shrink-0 flex-col gap-2 @2xl:flex-row">
        {canDispatch && canChange(run, live.now) ? (
          <>
            <HandleRun className={ACTION_SIZE} run={run} />
            <SetDriver
              className={ACTION_SIZE}
              run={run}
              runs={live.board.runs}
            />
          </>
        ) : null}
        <Button
          aria-label={`Open the ${time} run, Route ${run.routeNumber}`}
          className={ACTION_SIZE}
          nativeButton={false}
          render={<Link href={runHref(run) as Route} />}
          variant="outline"
        >
          Open
        </Button>
      </div>
    </article>
  );
}

function RunGroup({
  limit = Number.POSITIVE_INFINITY,
  note,
  row,
  runs,
  title,
}: {
  limit?: number;
  note?: string | null;
  row: (run: OfficeRunView) => ReactNode;
  runs: readonly OfficeRunView[];
  title: string;
}) {
  const id = useId();
  const [all, setAll] = useState(false);
  if (runs.length === 0) return null;
  const long = runs.length > limit;
  const shown = long && !all ? runs.slice(0, limit) : runs;
  return (
    <section aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-baseline gap-x-3 border-b pb-2">
        <h2 className="font-semibold" id={`${id}-title`}>
          {title}, {runs.length}
        </h2>
        {note ? <p className="text-sm">{note}</p> : null}
      </div>
      <ul className="divide-border divide-y" id={`${id}-list`}>
        {shown.map(row)}
      </ul>
      {long ? (
        <Button
          aria-controls={`${id}-list`}
          aria-expanded={all}
          className={cn("mt-2 w-full @2xl:w-auto", ACTION_SIZE)}
          onClick={() => setAll((value) => !value)}
          type="button"
          variant="outline"
        >
          {all
            ? `Show fewer ${title.toLowerCase()} runs`
            : `Show all ${runs.length} ${title.toLowerCase()} runs`}
        </Button>
      ) : null}
    </section>
  );
}

/** One run: the whole row opens it. Columns at a desk, stacked on a phone. */
function RunRow({
  live,
  past,
  run,
}: {
  live: LiveBoard;
  past: boolean;
  run: OfficeRunView;
}) {
  const [time = "", date] = leaves(run, live.board.day).split(", ");
  return (
    <li className="hover:bg-muted/50 relative grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 py-3 text-sm break-words @3xl:grid-cols-[5.5rem_minmax(0,3fr)_minmax(0,2fr)_9.5rem_minmax(0,4fr)]">
      <div className="row-span-4 @3xl:row-span-1">
        <p className="font-semibold tabular-nums">{time}</p>
        {date ? <p className="text-xs">{date}</p> : null}
      </div>
      <div>
        <Link
          className="focus-visible:after:ring-ring font-medium after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2"
          href={runHref(run) as Route}
        >
          <span className="sr-only">{time}, </span>
          Route {run.routeNumber}, {run.routeName}
        </Link>
        <p className="text-muted-foreground">{directionText(run)}</p>
      </div>
      <div className="flex flex-wrap gap-x-1 @3xl:block">
        <p className={run.driverUserId === null ? "font-medium" : undefined}>
          {driverText(run)}
          {run.busLabel ? <span className="@3xl:hidden">,</span> : null}
        </p>
        {run.busLabel ? <p>{run.busLabel}</p> : null}
      </div>
      <div className="flex flex-wrap content-start items-start gap-1">
        <RunBadge old={live.age.old} past={past} run={run} />
        <UnconfirmedBadge run={run} />
      </div>
      <div className="space-y-1">
        <Progress live={live} past={past} run={run} />
      </div>
    </li>
  );
}

/** What was seen of the run so far, in one or two lines. */
function Progress({
  live,
  past,
  run,
}: {
  live: LiveBoard;
  past: boolean;
  run: OfficeRunView;
}) {
  if (run.standing === "cancelled") {
    return <p>{run.cancelReason}</p>;
  }
  if (run.standing === "missed") {
    return (
      <>
        <p className="text-muted-foreground">No start was marked.</p>
        <HandledLine now={live.now} run={run} />
      </>
    );
  }
  if (run.standing === "scheduled") {
    const minutes = live.age.old ? null : minutesPastDeparture(run, live.now);
    return minutes === null ? null : (
      <p>{minutesText(minutes)} past its time, not started yet.</p>
    );
  }
  const last = lastMarkedStop(run);
  const start = startOf(run);
  const quiet = past || live.age.old ? null : quietMinutes(run, live.now);
  const seen = last?.reachedAt
    ? [`${last.stopName} ${clock(last.reachedAt)}`, lateness(run, last)?.text]
    : [start ? `Started ${clock(start)}` : null, "no stop marked"];
  return (
    <>
      <StopDots run={run} />
      <p className="text-muted-foreground">
        {seen.filter(Boolean).join(", ")}.
        {quiet === null
          ? ""
          : ` Quiet for ${minutesText(quiet)}, may have no signal.`}
      </p>
      {run.checkIns > 0 ? <p>{run.checkIns} checked in</p> : null}
      {run.standing === "under_way" ? (
        <HandledLine now={live.now} run={run} />
      ) : null}
    </>
  );
}
