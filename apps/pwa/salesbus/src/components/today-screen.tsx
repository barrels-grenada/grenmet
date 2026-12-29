"use client";

import type {
  SalesbusRoutePublic as Route,
  SalesbusRunPublic as Run,
  SalesbusRunSummary as RunSummary,
  SalesbusVisitPublic as Visit,
} from "@barrelsgd/api-client";
import { Empty, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/notice";
import { nextStop, RouteLine, stopStatus } from "@/components/route-line";
import { Total } from "@/components/so-far";
import { moneyText } from "@/lib/money";

interface RunOverviewProps {
  /** Back to the other routes, where today has more than one run. */
  readonly onBack: (() => void) | null;
  readonly onOpenStop: (stopId: string) => void;
  /** The stop that stands beside the route. Null on a phone. */
  readonly openStop: string | null;
  readonly run: Run;
  /** The server's totals; null while they are not known. */
  readonly soFar: RunSummary | null;
  readonly visits: readonly Visit[];
}

/**
 * Today's run: how far it is, and its stops on a line. On a phone the next step
 * is one big button under the thumb.
 */
export function RunOverview({
  onBack,
  onOpenStop,
  openStop,
  run,
  soFar,
  visits,
}: RunOverviewProps) {
  const done = run.stops.filter(
    (stop) => stopStatus(stop.id, visits) !== "waiting"
  ).length;
  return (
    <section className="flex flex-col gap-4 pb-3">
      <h2 className="text-2xl font-bold tracking-tight break-words">
        {run.route_name}
      </h2>
      <dl className="flex flex-wrap gap-x-7 gap-y-2">
        <Total label="stops done" value={`${done} of ${run.stops.length}`} />
        {soFar ? (
          <Total
            label="cash so far, XCD"
            value={moneyText(soFar.cash_collected_minor)}
          />
        ) : null}
      </dl>
      <div className="-mx-2.5">
        <RouteLine
          onOpen={onOpenStop}
          open={openStop}
          run={run}
          visits={visits}
        />
      </div>
      {onBack ? (
        <button
          className="text-pwa-accent min-h-14 self-start text-lg font-semibold"
          onClick={onBack}
          type="button"
        >
          Other routes
        </button>
      ) : null}
    </section>
  );
}

/** The next action stands between the scrollable route and the phone tabs. */
export function RunNextAction({
  onEndOfDay,
  onOpenStop,
  run,
  visits,
}: Pick<RunOverviewProps, "onOpenStop" | "run" | "visits"> & {
  readonly onEndOfDay: () => void;
}) {
  const next = nextStop(run, visits);
  return (
    <div className="border-pwa-rule -mx-5 shrink-0 border-t px-5 py-3">
      <button
        className={`${PRIMARY_BUTTON} w-full truncate`}
        onClick={() => (next ? onOpenStop(next.id) : onEndOfDay())}
        type="button"
      >
        {next ? `Open ${next.label}` : "See the day's totals"}
      </button>
    </div>
  );
}

/** Beside the route once every stop is behind the driver. */
export function AllDone({ onEndOfDay }: { readonly onEndOfDay: () => void }) {
  return (
    <section className="flex flex-col items-start gap-4 p-8">
      <h2 className="text-2xl font-bold tracking-tight">Every stop is done</h2>
      <p className="text-pwa-muted text-lg">
        Tap a stop to see what was recorded.
      </p>
      <button className={PRIMARY_BUTTON} onClick={onEndOfDay} type="button">
        See the day's totals
      </button>
    </section>
  );
}

interface RoutePickerProps {
  readonly busy: boolean;
  readonly onOpenRun: (run: Run) => void;
  readonly onStart: (route: Route) => void;
  readonly routes: Route[];
  readonly runs: Run[];
}

/** The routes to start or open today's run from. */
export function RoutePicker({
  busy,
  onOpenRun,
  onStart,
  routes,
  runs,
}: RoutePickerProps) {
  if (routes.length === 0) {
    return (
      <Empty>No routes yet. Open the Routes tab on a laptop to add one.</Empty>
    );
  }
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-2xl font-semibold tracking-tight">Today</h2>
      <ul className="flex flex-col gap-3">
        {routes.map((route) => {
          const existing = runs.find((row) => row.route_id === route.id);
          return (
            <li
              className="border-pwa-rule flex flex-col gap-3 rounded-xl border-2 p-4 md:flex-row md:flex-wrap md:items-center"
              key={route.id}
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <p className="text-xl font-bold break-words">{route.name}</p>
                <p className="text-pwa-muted text-base">
                  {route.stops.length}{" "}
                  {route.stops.length === 1 ? "stop" : "stops"}
                </p>
              </div>
              {existing ? (
                <button
                  className={SECONDARY_BUTTON}
                  onClick={() => onOpenRun(existing)}
                  type="button"
                >
                  Open today's run
                </button>
              ) : (
                <button
                  className={PRIMARY_BUTTON}
                  disabled={busy}
                  onClick={() => onStart(route)}
                  type="button"
                >
                  Start today's run
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
