"use client";

import type {
  SalesbusRunPublic as Run,
  SalesbusVisitPublic as Visit,
} from "@barrelsgd/api-client";
import { Icon } from "@barrelsgd/pwa-kit/components/icons";

type StopStatus = "waiting" | "done" | "skipped";

type RunStop = Run["stops"][number];

/** Each stop's status from the visits recorded so far. */
export function stopStatus(
  stopId: string,
  visits: readonly Visit[]
): StopStatus {
  const visit = visits.find((row) => row.stop_id === stopId);
  if (!visit) {
    return "waiting";
  }
  return visit.outcome === "visited" ? "done" : "skipped";
}

/** The first stop in driving order that has no visit yet; null when all have one. */
export function nextStop(run: Run, visits: readonly Visit[]): RunStop | null {
  return (
    run.stops.find((stop) => stopStatus(stop.id, visits) === "waiting") ?? null
  );
}

/** The run as a line with its stops on it, in driving order. */
export function RouteLine({
  onOpen,
  open,
  run,
  visits,
}: {
  readonly onOpen: (stopId: string) => void;
  /** The stop that stands beside the line. Null on a phone. */
  readonly open: string | null;
  readonly run: Run;
  readonly visits: readonly Visit[];
}) {
  const next = nextStop(run, visits);
  return (
    <ol className="flex flex-col">
      {run.stops.map((stop, index) => (
        <LineStop
          key={stop.id}
          next={next?.id === stop.id}
          onOpen={() => onOpen(stop.id)}
          open={open === stop.id}
          previousDone={
            stopStatus(run.stops[index - 1]?.id ?? "", visits) !== "waiting"
          }
          status={stopStatus(stop.id, visits)}
          stop={stop}
        />
      ))}
    </ol>
  );
}

const MARKER =
  "relative z-10 grid size-10 shrink-0 place-items-center rounded-full text-base font-bold";

function LineStop({
  next,
  onOpen,
  open,
  previousDone,
  status,
  stop,
}: {
  readonly next: boolean;
  readonly onOpen: () => void;
  readonly open: boolean;
  readonly previousDone: boolean;
  readonly status: StopStatus;
  readonly stop: RunStop;
}) {
  return (
    <li
      // Each half reaches this row's midpoint, even when a name wraps.
      className={`relative before:pointer-events-none before:absolute before:top-0 before:bottom-1/2 before:left-[1.8125rem] before:w-[3px] after:pointer-events-none after:absolute after:top-1/2 after:bottom-0 after:left-[1.8125rem] after:w-[3px] first:before:hidden last:after:hidden ${
        previousDone ? "before:bg-pwa-text" : "before:bg-pwa-rule"
      } ${status === "waiting" ? "after:bg-pwa-rule" : "after:bg-pwa-text"} ${
        open ? "bg-pwa-accent/10 rounded-xl" : ""
      }`}
    >
      <button
        aria-current={open ? "true" : undefined}
        className="flex min-h-18 w-full items-center gap-3.5 rounded-xl px-2.5 py-2 text-left"
        onClick={onOpen}
        type="button"
      >
        <Marker next={next} status={status} stop={stop} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={`text-lg leading-snug break-words ${next ? "font-bold" : "font-semibold"}`}
          >
            {stop.label}
          </span>
          <StatusWords next={next} status={status} />
        </span>
        <Icon className="text-pwa-muted size-5" name="right" />
      </button>
    </li>
  );
}

function StatusWords({
  next,
  status,
}: {
  readonly next: boolean;
  readonly status: StopStatus;
}) {
  if (next) {
    return (
      <span className="text-pwa-accent text-base font-semibold">Next stop</span>
    );
  }
  if (status === "waiting") {
    return <span className="sr-only">Waiting</span>;
  }
  return (
    <span className="text-pwa-muted text-base">
      {status === "done" ? "Done" : "Skipped"}
    </span>
  );
}

function Marker({
  next,
  status,
  stop,
}: {
  readonly next: boolean;
  readonly status: StopStatus;
  readonly stop: RunStop;
}) {
  if (status !== "waiting") {
    return (
      <span className={`${MARKER} bg-pwa-text text-pwa-background`}>
        <Icon
          className="size-5"
          name={status === "done" ? "check" : "skipped"}
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${MARKER} ${
        next
          ? "bg-pwa-accent text-pwa-on-accent"
          : "border-pwa-rule bg-pwa-background border-[3px]"
      }`}
    >
      {stop.position}
    </span>
  );
}
