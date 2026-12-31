"use client";

import type { OfficeRunView, RunBoard } from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Card } from "@barrelsgd/ui/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@barrelsgd/ui/components/ui/empty";
import type { Route } from "next";
import Link from "next/link";
import {
  canChange,
  clock,
  dayLabel,
  directionText,
  driverText,
  endOf,
  grenadaDay,
  inOfficeWindow,
  lateness,
  leaves,
  minutesPastDeparture,
  minutesText,
  momentText,
  quietMinutes,
  startOf,
  stopMark,
} from "@/lib/transport/runs";
import { BusAccessNeeded, BusHeader } from "./portal";
import { CancelRun, canHandle, HandledLine, HandleRun } from "./run-actions";
import {
  ACTION_SIZE,
  BehindNotice,
  CheckedLine,
  RunBadge,
  StopDot,
  UnconfirmedBadge,
} from "./run-parts";
import { SetDriver } from "./set-driver";
import type { LiveBoard } from "./use-run-board";
import { useCanDispatch, useRunBoard } from "./use-run-board";

/** One run with its stops. It reads the board of its service day. */
export function BusRunDetail({
  day,
  first,
  tripId,
}: {
  day: string;
  first: RunBoard;
  tripId: number;
}) {
  const live = useRunBoard(day, first);
  const canDispatch = useCanDispatch();
  if (live.forbidden) {
    return <BusAccessNeeded />;
  }
  const today = grenadaDay(live.now);
  const crumbs = [
    { href: "/bus", label: "Bus today" },
    ...(day === today
      ? []
      : [{ href: `/bus?day=${day}`, label: dayLabel(day) }]),
  ];
  const run = live.board.runs.find(
    (item) => item.tripId === tripId && item.serviceDate === day
  );
  if (!run) return <NoSuchRun crumbs={crumbs} day={day} live={live} />;

  return (
    <div className="@container max-w-3xl space-y-6">
      <BusHeader
        crumbs={crumbs}
        title={`${leaves(run, day)}, Route ${run.routeNumber}`}
      >
        <CheckedLine live={live} />
      </BusHeader>
      <BehindNotice live={live} />
      <RunState live={live} past={day < today} run={run} />
      {canDispatch ? <RunActions live={live} run={run} /> : null}
      <Card className="gap-3 p-4">
        <div className="flex flex-col justify-between gap-3 @2xl:flex-row @2xl:items-center">
          <div className="min-w-0 space-y-1 text-sm break-words">
            <h2 className="text-base font-semibold">Driver and bus</h2>
            <p>
              {driverText(run)}
              {run.busLabel ? `, ${run.busLabel}` : ""}
            </p>
            {run.driverUserId !== null && !run.busLabel ? (
              <p className="text-muted-foreground">No bus set.</p>
            ) : null}
          </div>
          {canDispatch && canChange(run, live.now) ? (
            <SetDriver
              className={ACTION_SIZE}
              run={run}
              runs={live.board.runs}
            />
          ) : null}
        </div>
      </Card>
      <Stops live={live} run={run} />
    </div>
  );
}

function NoSuchRun({
  crumbs,
  day,
  live,
}: {
  crumbs: { href: string; label: string }[];
  day: string;
  live: LiveBoard;
}) {
  return (
    <div className="@container space-y-6">
      <BusHeader crumbs={crumbs} title="Bus run">
        <CheckedLine live={live} />
      </BusHeader>
      <BehindNotice live={live} />
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            <h2>This run is not on the board of {dayLabel(day)}</h2>
          </EmptyTitle>
          <EmptyDescription>
            The timetable may have changed since the link was made.
          </EmptyDescription>
        </EmptyHeader>
        <Button
          nativeButton={false}
          render={<Link href={`/bus?day=${day}` as Route} />}
          variant="outline"
        >
          See the runs of that day
        </Button>
      </Empty>
    </div>
  );
}

/** What the run is and how it goes, in the order a caller needs it. */
function RunState({
  live,
  past,
  run,
}: {
  live: LiveBoard;
  past: boolean;
  run: OfficeRunView;
}) {
  const waiting = run.standing === "late" || run.standing === "scheduled";
  const overdue =
    waiting && !live.age.old ? minutesPastDeparture(run, live.now) : null;
  const quiet = past || live.age.old ? null : quietMinutes(run, live.now);
  const end = endOf(run);
  const lines = [
    overdue === null ? null : `${minutesText(overdue)} past its time.`,
    startText(run),
    end ? `Ended ${clock(end)}.` : null,
    run.cancelledAt
      ? `Cancelled ${momentText(run.cancelledAt, live.now)}.`
      : null,
    run.standing === "missed" ? "No start was marked." : null,
    quiet === null
      ? null
      : `Quiet for ${minutesText(quiet)}, may have no signal.`,
    run.timetableStatus === "awaiting_confirmation"
      ? "Its planned times are not confirmed."
      : null,
  ].filter(Boolean);
  return (
    <div className="space-y-2 text-sm break-words">
      <p className="flex flex-wrap gap-2">
        <RunBadge old={live.age.old} past={past} run={run} />
        <UnconfirmedBadge run={run} />
      </p>
      <p className="font-medium">
        {run.routeName}, {directionText(run)}. {run.shiftName} shift.
      </p>
      {lines.length > 0 ? <p>{lines.join(" ")}</p> : null}
      {run.standing === "cancelled" ? (
        <p>
          <span className="font-medium">Reason, as riders see it:</span>{" "}
          {run.cancelReason}
        </p>
      ) : (
        <HandledLine now={live.now} run={run} />
      )}
      <p>
        {run.checkIns === 0
          ? "Nobody has checked in."
          : `${run.checkIns} ${run.checkIns === 1 ? "person" : "people"} checked in.`}
      </p>
    </div>
  );
}

function startText(run: OfficeRunView): string | null {
  const start = startOf(run);
  if (!start) return null;
  const late = run.startedLate
    ? minutesPastDeparture(run, Date.parse(start))
    : null;
  return `Started ${clock(start)}${late === null ? "" : `, ${minutesText(late)} late`}.`;
}

/** What the office can do with the whole run. */
function RunActions({ live, run }: { live: LiveBoard; run: OfficeRunView }) {
  const user = useSessionUser();
  const handle = canHandle(run, user.id) && inOfficeWindow(run, live.now);
  const cancel = canChange(run, live.now);
  if (!(handle || cancel)) return null;
  return (
    <div className="flex flex-col gap-2 @2xl:flex-row">
      {handle ? <HandleRun className={ACTION_SIZE} run={run} /> : null}
      {cancel ? <CancelRun className={ACTION_SIZE} run={run} /> : null}
    </div>
  );
}

function Stops({ live, run }: { live: LiveBoard; run: OfficeRunView }) {
  return (
    <section aria-labelledby="run-stops" className="space-y-2">
      <h2 className="text-lg font-semibold" id="run-stops">
        Stops, {run.stops.length}
      </h2>
      {run.stops.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          The timetable lists no stops for this run.
        </p>
      ) : (
        <ol className="divide-border divide-y border-y">
          {run.stops.map((stop) => (
            <li
              className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-baseline gap-x-3 py-2.5 text-sm"
              key={stop.sequence}
            >
              <StopDot mark={stopMark(run, stop)} />
              <div className="min-w-0 break-words">
                <p className="font-medium">{stop.stopName}</p>
                <p className="text-muted-foreground tabular-nums">
                  {stop.scheduledAt
                    ? `Planned ${stop.timepoint ? "" : "about "}${clock(stop.scheduledAt)}`
                    : "No planned time"}
                </p>
              </div>
              <StopSeen old={live.age.old} run={run} stop={stop} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** What was seen at a stop: the marked time, or that there is none. */
function StopSeen({
  old,
  run,
  stop,
}: {
  old: boolean;
  run: OfficeRunView;
  stop: OfficeRunView["stops"][number];
}) {
  if (stop.reachedAt) {
    const late = lateness(run, stop);
    return (
      <div className="text-right">
        <p className="font-medium tabular-nums">
          <span className="sr-only">Marked </span>
          {clock(stop.reachedAt)}
        </p>
        {late ? <p className="text-muted-foreground">{late.text}</p> : null}
        {stop.reachedLate ? (
          <p className="text-muted-foreground">Phone sent it later</p>
        ) : null}
      </div>
    );
  }
  if (run.standing === "cancelled") return null;
  if (stopMark(run, stop) === "not_marked") {
    return <p className="text-right">Not marked</p>;
  }
  return run.standing === "under_way" && !old ? (
    <p className="text-muted-foreground text-right">Still to come</p>
  ) : null;
}
