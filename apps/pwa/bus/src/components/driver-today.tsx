import type { RunView } from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import {
  Body,
  Button,
  CallTransport,
  ErrorLine,
  Icon,
  Middle,
  Title,
} from "@/components/ui";
import { WaitingWork } from "@/components/waiting-work";
import {
  clockWarning,
  dayOf,
  dayText,
  plural,
  savedText,
  timeNow,
  timeText,
} from "@/lib/clock";
import { endOf, nextRun, startOf } from "@/lib/run-state";
import type { Driver } from "@/lib/use-driver";
import type { Work } from "@/lib/use-work";

export function toOrFrom(run: Pick<RunView, "direction">): string {
  return run.direction === "inbound" ? "To the airport" : "From the airport";
}

export function runKey(run: RunView): string {
  return `${run.tripId}:${run.serviceDate}`;
}

/** Today for a driver: the runs in time order; only the next one has a button. */
export function DriverToday({
  driver,
  hint,
  onOpen,
  work,
}: {
  readonly driver: Driver;
  readonly hint?: ReactNode;
  readonly onOpen: (run: RunView) => void;
  readonly work: Work;
}) {
  const { runs } = driver;
  const now = timeNow();
  const day = dayText(dayOf(now));
  const warning = clockWarning();
  const next = nextRun(runs);
  const waits = <WaitingWork work={work} />;

  if (runs.length === 0) {
    return (
      <Body>
        <Title sub={day}>Today</Title>
        {waits}
        <Middle>
          {driver.current ? (
            <NoRuns driver={driver} />
          ) : (
            <NotLoaded driver={driver} />
          )}
        </Middle>
      </Body>
    );
  }

  return (
    <Body>
      <Title sub={`${day}. ${plural(runs.length, "run")}.`}>Today</Title>
      {warning ? <p className="text-pwa-muted">{warning}</p> : null}
      {driver.problem && driver.savedAt ? (
        <div className="flex flex-col gap-3">
          <ErrorLine>
            Your runs could not be checked. Saved{" "}
            {savedText(driver.savedAt, now)}.
          </ErrorLine>
          <Button disabled={driver.loading} onPress={driver.reload}>
            {driver.loading ? "Checking…" : "Check again"}
          </Button>
        </div>
      ) : null}
      {waits}
      <ul className="divide-pwa-rule flex flex-col divide-y">
        {runs.map((run) =>
          run === next ? (
            <li className="py-3 first:pt-0" key={runKey(run)}>
              <NextRun onOpen={() => onOpen(run)} run={run} />
            </li>
          ) : (
            <li key={runKey(run)}>
              <button
                className="focus-visible:outline-pwa-accent flex min-h-14 w-full items-start gap-3 rounded-lg py-3 text-left focus-visible:outline-3"
                onClick={() => onOpen(run)}
                type="button"
              >
                <span className="w-20 shrink-0 text-lg leading-snug font-bold whitespace-nowrap">
                  {timeText(run.departsAt)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-lg leading-snug font-bold wrap-break-word">
                    Route {run.routeNumber}, {run.routeName}
                  </span>
                  <RunState run={run} />
                </span>
              </button>
            </li>
          )
        )}
      </ul>
      {next === null ? <p>No more runs for you today.</p> : null}
      {hint}
    </Body>
  );
}

function RunState({ run }: { readonly run: RunView }) {
  if (run.status === "cancelled") {
    return (
      <span className="text-pwa-bad flex items-center gap-1.5 font-semibold">
        <Icon name="cross" small />
        Cancelled, do not drive
      </span>
    );
  }
  const end = endOf(run);
  return (
    <span className="text-pwa-muted block">
      {run.status === "ended" && end
        ? `Ended at ${timeText(end)}`
        : toOrFrom(run)}
    </span>
  );
}

function NextRun({
  onOpen,
  run,
}: {
  readonly onOpen: () => void;
  readonly run: RunView;
}) {
  const first = run.stops[0];
  const firstStop = first ? `First stop ${first.stopName}.` : "";
  const start = startOf(run);
  const note =
    run.status === "under_way" && start
      ? `Started at ${timeText(start)}.`
      : firstStop;
  return (
    <div className="border-pwa-accent flex flex-col gap-3 rounded-2xl border-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className="text-[2rem] leading-none font-bold tracking-tight">
          {timeText(run.departsAt)}
        </h2>
        {run.busLabel ? (
          <span className="flex min-w-0 items-center gap-1.5 font-semibold">
            <span className="text-pwa-accent">
              <Icon name="bus" small />
            </span>
            <span className="min-w-0 wrap-break-word">{run.busLabel}</span>
          </span>
        ) : null}
      </div>
      <div>
        <p className="text-xl leading-snug font-bold wrap-break-word">
          Route {run.routeNumber}, {run.routeName}
        </p>
        <p>
          {toOrFrom(run)}. {note}
        </p>
      </div>
      <Button look="primary" onPress={onOpen}>
        {run.status === "under_way" ? "Go on with this run" : "Open this run"}
      </Button>
    </div>
  );
}

function NoRuns({ driver }: { readonly driver: Driver }) {
  return (
    <>
      <h2 className="text-[1.75rem] leading-tight font-bold tracking-tight">
        No runs for you today
      </h2>
      <p>When Transport gives you a run, it shows here.</p>
      {driver.savedAt ? (
        <p className="text-pwa-muted" role="status">
          {driver.loading
            ? "Checking…"
            : `Checked at ${timeText(driver.savedAt)}`}
        </p>
      ) : null}
      <Button disabled={driver.loading} onPress={driver.reload}>
        Check again
      </Button>
      <CallTransport phone={driver.officePhone} />
    </>
  );
}

/** A failed load must never look like a free day. */
function NotLoaded({ driver }: { readonly driver: Driver }) {
  if (driver.problem === null) {
    return (
      <p className="text-pwa-muted text-lg" role="status">
        Loading your runs…
      </p>
    );
  }
  return (
    <>
      <ErrorLine>Your runs could not be loaded</ErrorLine>
      <p>
        This does not mean you are free. Try again
        {driver.officePhone ? ", or call Transport" : ", or ask Transport"}.
      </p>
      <Button disabled={driver.loading} look="primary" onPress={driver.reload}>
        {driver.loading ? "Loading…" : "Try again"}
      </Button>
      <CallTransport phone={driver.officePhone} />
    </>
  );
}
