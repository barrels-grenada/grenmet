"use client";

import type {
  SalesbusRoutePublic as Route,
  SalesbusRunPublic as Run,
  SalesbusVisitCreate,
  SalesbusVisitPublic as Visit,
} from "@barrelsgd/api-client";
import type { AppTabs } from "@barrelsgd/pwa-kit/components/app-bar";
import {
  NoConnection,
  OfflineNotice,
} from "@barrelsgd/pwa-kit/components/no-connection";
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import type { DraftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { useBackOnline } from "@barrelsgd/pwa-kit/lib/use-online";
import { useWide } from "@barrelsgd/pwa-kit/lib/use-wide";
import type { ComponentProps, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DayScreen } from "@/components/day-screen";
import { Loading, ProblemNotice } from "@/components/notice";
import { OfficeScreen } from "@/components/office-screen";
import { nextStop } from "@/components/route-line";
import { SoFar, useSoFar } from "@/components/so-far";
import { StopRecord } from "@/components/stop-record";
import { StopScreen } from "@/components/stop-screen";
import { AllDone, RoutePicker, RunOverview } from "@/components/today-screen";
import type { Drafts, StopDraft } from "@/lib/drafts";
import { draftsOf } from "@/lib/drafts";
import { grenadaToday } from "@/lib/money";
import type { Outcome, Problem } from "@/lib/problems";
import type { VanSession } from "@/lib/session";
import type { BusinessChoice, ProductChoice } from "@/lib/van-api";
import {
  createRoute,
  getSummary,
  listProducts,
  listRoutes,
  listRuns,
  listVisits,
  recordVisit,
  startRun,
} from "@/lib/van-api";

export type Tab = "today" | "day" | "routes";

const TABS = [
  { icon: "van", id: "today", label: "Today" },
  { icon: "receipt", id: "day", label: "End of day" },
  { icon: "route", id: "routes", label: "Routes" },
] as const;

interface WorkspaceProps {
  readonly business: BusinessChoice;
  readonly onSessionEnded: () => void;
  readonly session: VanSession;
  /** Draws the top line with these tabs in it, and what stands under it. */
  readonly top: (tabs: AppTabs<Tab>) => ReactNode;
}

interface Loaded {
  readonly products: ProductChoice[];
  /** Counts the reads: an open stop starts again on the prices of the newest. */
  readonly read: number;
  readonly routes: Route[];
  readonly runs: Run[];
}

/**
 * One business's Salesbus: Today, End of day and Routes. On a phone one screen at a
 * time; with room for two columns the open stop stands beside the route.
 */
export function Workspace({
  business,
  onSessionEnded,
  session,
  top,
}: WorkspaceProps) {
  const wide = useWide();
  // True once this business was read: a later read then replaces it in place.
  const read = useRef(false);
  const [tab, setTab] = useState<Tab>("today");
  const [data, setData] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const opened = useRef(runId);
  opened.current = runId;
  const [visits, setVisits] = useState<Visit[]>([]);
  const [stop, setStop] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const drafts: Drafts = useMemo(
    () => draftsOf(session.person()?.id ?? null, business.id),
    [session, business.id]
  );

  const fail = useCallback(
    (next: Problem) => {
      if (next.kind === "session-ended") {
        onSessionEnded();
        return;
      }
      setProblem(next);
    },
    [onSessionEnded]
  );

  const loadVisits = useCallback(
    async (id: string) => {
      const outcome = await listVisits(session, business.id, id);
      if (outcome.ok) {
        setVisits(outcome.value);
        for (const visit of outcome.value) {
          // Recorded, from here or from another phone: nothing is left to finish.
          drafts.stop(id, visit.stop_id).clear();
        }
      } else {
        fail(outcome.problem);
      }
    },
    [session, business.id, drafts, fail]
  );

  const load = useCallback(async () => {
    setProblem(null);
    if (!read.current) {
      setData(null);
    }
    const [routes, runs, products] = await Promise.all([
      listRoutes(session, business.id),
      listRuns(session, business.id, grenadaToday()),
      listProducts(session, business.id),
    ]);
    if (!routes.ok) {
      fail(routes.problem);
      return;
    }
    if (!runs.ok) {
      fail(runs.problem);
      return;
    }
    if (!products.ok) {
      fail(products.problem);
      return;
    }
    read.current = true;
    setData((current) => ({
      read: (current?.read ?? 0) + 1,
      routes: routes.value,
      runs: runs.value,
      products: products.value,
    }));
    const only = runs.value.length === 1 ? (runs.value[0] ?? null) : null;
    if (only) {
      setRunId(only.id);
      await loadVisits(only.id);
    } else if (opened.current !== null) {
      await loadVisits(opened.current);
    }
  }, [session, business.id, fail, loadVisits]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = data?.runs.find((row) => row.id === runId) ?? null;
  const openStop = tab === "today" ? stopToShow(run, visits, stop, wide) : null;
  const counting =
    openStop !== null && (!wide || drafts.typed(run?.id ?? "", openStop));
  useReadAgain(load, { counting, failed: problem !== null, openStop });

  // The phone's Back: from another tab to Today, from a run to the other routes.
  // An open stop adds its own step.
  useBackStep(tab !== "today", () => setTab("today"));
  const severalRuns = (data?.runs.length ?? 0) > 1;
  useBackStep(severalRuns && runId !== null, () => setRunId(null));

  const summaryOf = useCallback(
    (id: string) => getSummary(session, business.id, id),
    [session, business.id]
  );
  const soFar = useSoFar(summaryOf, run?.id ?? null, visits.length);

  async function openRun(next: Run) {
    setRunId(next.id);
    setStop(null);
    setVisits([]);
    await loadVisits(next.id);
  }

  async function start(route: Route) {
    setBusy(true);
    const outcome = await startRun(session, business.id, route.id);
    setBusy(false);
    if (!outcome.ok) {
      fail(outcome.problem);
      return;
    }
    const started = outcome.value;
    setData((current) =>
      current
        ? {
            ...current,
            runs: [
              ...current.runs.filter((row) => row.id !== started.id),
              started,
            ],
          }
        : current
    );
    await openRun(started);
  }

  const head = top({ current: tab, items: TABS, onTab: setTab });
  if (problem) {
    return (
      <Page head={head}>
        <NotRead kept={drafts.any()} onRetry={load} problem={problem} />
      </Page>
    );
  }
  if (data === null) {
    return (
      <Page head={head}>
        <Loading what="your routes" />
      </Page>
    );
  }

  if (tab === "today" && run) {
    return (
      <TodayRun
        head={head}
        onBack={severalRuns ? () => setRunId(null) : null}
        onEndOfDay={() => setTab("day")}
        onOpenStop={setStop}
        openStop={openStop}
        run={run}
        soFar={soFar}
        visits={visits}
        wide={wide}
      >
        {openStop === null ? null : (
          <OneStop
            beside={wide}
            draft={drafts.stop(run.id, openStop)}
            key={`${openStop}.${data.read}`}
            onClose={() => setStop(null)}
            onSaved={(visit) => {
              setVisits((current) => [
                ...current.filter((row) => row.stop_id !== visit.stop_id),
                visit,
              ]);
              setStop(null);
            }}
            products={data.products}
            run={run}
            save={(visit) => recordVisit(session, business.id, run.id, visit)}
            stopId={openStop}
            visits={visits}
          />
        )}
      </TodayRun>
    );
  }

  return (
    <Page head={head}>
      <OfflineNotice />
      {tab === "today" ? (
        <RoutePicker
          busy={busy}
          onOpenRun={(chosen) => void openRun(chosen)}
          onStart={(route) => void start(route)}
          routes={data.routes}
          runs={data.runs}
        />
      ) : null}
      {tab === "day" ? <DayScreen load={summaryOf} runs={data.runs} /> : null}
      {tab === "routes" ? (
        <OfficeScreen
          create={(input) => createRoute(session, business.id, input)}
          draft={drafts.route}
          onCreated={(route) =>
            setData((current) =>
              current
                ? { ...current, routes: [...current.routes, route] }
                : current
            )
          }
          routes={data.routes}
        />
      ) : null}
    </Page>
  );
}

/** The chosen stop. Beside the route one is always open: else the next one. */
function stopToShow(
  run: Run | null,
  visits: readonly Visit[],
  chosen: string | null,
  wide: boolean
): string | null {
  if (run === null) {
    return null;
  }
  return chosen ?? (wide ? (nextStop(run, visits)?.id ?? null) : null);
}

/**
 * Back online, what was read before is read again, but not while the driver counts
 * at a stop: that would change prices. It waits until that stop closes.
 */
function useReadAgain(
  load: () => Promise<void>,
  {
    counting,
    failed,
    openStop,
  }: {
    readonly counting: boolean;
    /** The screen that says so tries again itself. */
    readonly failed: boolean;
    readonly openStop: string | null;
  }
): void {
  const later = useRef(false);
  useBackOnline(
    useCallback(() => {
      if (failed) {
        return;
      }
      if (counting) {
        later.current = true;
      } else {
        void load();
      }
    }, [counting, failed, load])
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when another stop opens
  useEffect(() => {
    if (later.current) {
      later.current = false;
      void load();
    }
  }, [load, openStop]);
}

/**
 * Today's run. On a phone the route, or the open stop instead of it. With room the
 * route, the stop and (on a computer) the totals stand side by side.
 */
function TodayRun({
  children,
  head,
  ...overview
}: ComponentProps<typeof RunOverview> & {
  /** The open stop. */
  readonly children: ReactNode;
  readonly head: ReactNode;
}) {
  if (!overview.wide) {
    return (
      children ?? (
        <Page head={head}>
          <OfflineNotice />
          <RunOverview {...overview} openStop={null} />
        </Page>
      )
    );
  }
  return (
    <>
      {head}
      <div className="flex min-h-0 flex-1">
        <div className="border-pwa-rule w-80 shrink-0 overflow-y-auto border-r p-6 xl:w-88">
          <RunOverview {...overview} />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="px-8 pt-4 empty:hidden">
            <OfflineNotice />
          </div>
          {children ?? <AllDone onEndOfDay={overview.onEndOfDay} />}
        </div>
        <SoFar summary={overview.soFar} />
      </div>
    </>
  );
}

/** Why the business could not be read, with the way to try again. */
function NotRead({
  kept,
  onRetry,
  problem,
}: {
  readonly kept: boolean;
  readonly onRetry: () => Promise<void>;
  readonly problem: Problem;
}) {
  return problem.kind === "no-signal" ? (
    <NoConnection app="Salesbus" kept={kept} onRetry={onRetry} />
  ) : (
    <ProblemNotice onRetry={() => void onRetry()} problem={problem} />
  );
}

/** The top line over one column of content, clear of the tabs on a phone. */
function Page({
  children,
  head,
}: {
  readonly children: ReactNode;
  readonly head: ReactNode;
}) {
  return (
    <>
      <div className="flex flex-col gap-4 pt-[max(0.5rem,env(safe-area-inset-top))] md:contents">
        {head}
      </div>
      <div className="flex flex-col gap-5 pt-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:min-h-0 md:flex-1 md:overflow-y-auto md:p-8">
        <div className="flex w-full flex-col gap-5 md:mx-auto md:max-w-4xl">
          {children}
        </div>
      </div>
    </>
  );
}

/** One stop: the form, or what was recorded once it is behind the driver. */
function OneStop({
  beside,
  draft,
  onClose,
  onSaved,
  products,
  run,
  save,
  stopId,
  visits,
}: {
  readonly beside: boolean;
  readonly draft: DraftSlot<StopDraft>;
  readonly onClose: () => void;
  readonly onSaved: (visit: Visit) => void;
  readonly products: ProductChoice[];
  readonly run: Run;
  readonly save: (visit: SalesbusVisitCreate) => Promise<Outcome<Visit>>;
  readonly stopId: string;
  readonly visits: readonly Visit[];
}) {
  const stop = run.stops.find((row) => row.id === stopId);
  const visit = visits.find((row) => row.stop_id === stopId);
  const label = stop?.label ?? "";
  const place = `Stop ${stop?.position ?? ""} of ${run.stops.length}`;
  return visit ? (
    <StopRecord
      beside={beside}
      label={label}
      onClose={onClose}
      place={place}
      products={products}
      visit={visit}
    />
  ) : (
    <StopScreen
      beside={beside}
      draft={draft}
      label={label}
      onCancel={onClose}
      onSaved={onSaved}
      place={place}
      products={products}
      save={save}
      stopId={stopId}
    />
  );
}
