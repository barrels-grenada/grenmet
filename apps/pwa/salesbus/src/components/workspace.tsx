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
import {
  AllDone,
  RoutePicker,
  RunNextAction,
  RunOverview,
} from "@/components/today-screen";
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

  const load = useCallback(
    async (shouldDefer?: () => boolean) => {
      setProblem(null);
      if (!read.current) {
        setData(null);
      }
      const [routes, runs, products] = await Promise.all([
        listRoutes(session, business.id),
        listRuns(session, business.id, grenadaToday()),
        listProducts(session, business.id),
      ]);
      if (shouldDefer?.()) {
        return;
      }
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
      if (!read.current && runs.value.length === 1) {
        setRunId(runs.value[0]?.id ?? null);
      }
      read.current = true;
      setData((current) => ({
        read: (current?.read ?? 0) + 1,
        routes: routes.value,
        runs: runs.value,
        products: products.value,
      }));
    },
    [session, business.id, fail]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const run = data?.runs.find((row) => row.id === runId) ?? null;
  const activeRunId = run?.id ?? null;
  const { visits, clearVisits, addVisit } = useRecordedVisits({
    runId: activeRunId,
    revision: data?.read,
    session,
    businessId: business.id,
    drafts,
    fail,
  });
  const next = tab === "today" && run && visits ? nextStop(run, visits) : null;
  const [shown, setStop] = useStopSelection(wide, next?.id ?? null);
  const openStop = tab === "today" ? shown : null;
  useReadAgain(load, {
    counting: () =>
      run !== null && openStop !== null && drafts.typed(run.id, openStop),
    failed: problem !== null,
    openStop,
  });

  // The phone's Back: from another tab to Today, from a run to the other routes.
  // An open stop adds its own step.
  const otherRoutes = data?.routes.some((route) => route.id !== run?.route_id);
  function closeRun() {
    setRunId(null);
    setStop(null);
    clearVisits();
  }
  useBackStep(Boolean(otherRoutes) && run !== null, closeRun);
  useBackStep(tab !== "today", () => setTab("today"));

  const summaryOf = useCallback(
    (id: string) => getSummary(session, business.id, id),
    [session, business.id]
  );
  const soFar = useSoFar(summaryOf, activeRunId, visits);

  function openRun(next: Run) {
    setRunId(next.id);
    setStop(null);
    clearVisits();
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
    openRun(started);
  }

  const head = top({ current: tab, items: TABS, onTab: setTab });
  if (problem) {
    return (
      <Page head={head}>
        <NotRead kept={drafts.any()} onRetry={load} problem={problem} />
      </Page>
    );
  }
  if (data === null || (tab === "today" && run && visits === null)) {
    return (
      <Page head={head}>
        <Loading what="your routes" />
      </Page>
    );
  }

  if (tab === "today" && run && visits) {
    return (
      <TodayRun
        head={head}
        onBack={otherRoutes ? closeRun : null}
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
              addVisit(visit);
              setStop((current) =>
                current === visit.stop_id ? null : current
              );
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
          onOpenRun={openRun}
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

function useStopSelection(wide: boolean, next: string | null) {
  const [stop, setStop] = useState<string | null>(null);
  const [wasWide, setWasWide] = useState(wide);
  // The stop the wide layout opened for the driver stays open on rotation.
  if (wasWide !== wide) {
    setWasWide(wide);
    if (!wide && stop === null) {
      setStop(next);
    }
  }
  return [stop ?? (wide ? next : null), setStop] as const;
}

/** Only shows a run once its recorded visits are known. */
function useRecordedVisits({
  businessId,
  drafts,
  fail,
  revision,
  runId,
  session,
}: {
  readonly businessId: string;
  readonly drafts: Drafts;
  readonly fail: (problem: Problem) => void;
  readonly revision: number | undefined;
  readonly runId: string | null;
  readonly session: VanSession;
}) {
  const [recorded, setRecorded] = useState<{
    runId: string;
    read: number;
    visits: Visit[];
  } | null>(null);
  useEffect(() => {
    if (runId === null || revision === undefined) {
      return;
    }
    let current = true;
    void listVisits(session, businessId, runId).then((outcome) => {
      if (!current) {
        return;
      }
      if (!outcome.ok) {
        fail(outcome.problem);
        return;
      }
      for (const visit of outcome.value) {
        drafts.stop(runId, visit.stop_id).clear();
      }
      setRecorded({ runId, read: revision, visits: outcome.value });
    });
    return () => {
      current = false;
    };
  }, [runId, revision, session, businessId, drafts, fail]);

  return {
    visits:
      recorded?.runId === runId && recorded.read === revision
        ? recorded.visits
        : null,
    clearVisits: () => setRecorded(null),
    addVisit: (visit: Visit) =>
      setRecorded((current) =>
        current?.runId === visit.run_id
          ? {
              ...current,
              visits: [
                ...current.visits.filter(
                  (row) => row.stop_id !== visit.stop_id
                ),
                visit,
              ],
            }
          : current
      ),
  };
}

/**
 * Back online, what was read before is read again, but not while the driver counts
 * at a stop: that would change prices. It waits until that stop closes.
 */
function useReadAgain(
  load: (shouldDefer: () => boolean) => Promise<void>,
  {
    counting,
    failed,
    openStop,
  }: {
    readonly counting: () => boolean;
    /** The screen that says so tries again itself. */
    readonly failed: boolean;
    readonly openStop: string | null;
  }
): void {
  const later = useRef(false);
  const isCounting = useRef(counting);
  isCounting.current = counting;
  const refresh = useCallback(() => {
    const defer = () => {
      later.current = isCounting.current();
      return later.current;
    };
    if (!defer()) {
      void load(defer);
    }
  }, [load]);
  useBackOnline(() => {
    if (!failed) {
      refresh();
    }
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when another stop opens
  useEffect(() => {
    if (later.current) {
      refresh();
    }
  }, [refresh, openStop]);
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
  readonly onEndOfDay: () => void;
  readonly wide: boolean;
}) {
  const { wide, openStop, onEndOfDay } = overview;
  const phoneStop = !wide && openStop !== null;
  return (
    <>
      {phoneStop ? null : (
        <div className="pt-[max(0.5rem,env(safe-area-inset-top))] md:contents">
          {head}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {phoneStop ? null : (
          <div className="md:border-pwa-rule flex min-w-0 flex-1 flex-col pb-[calc(4.25rem+1px+env(safe-area-inset-bottom))] md:w-[36%] md:max-w-88 md:flex-none md:border-r md:pb-0 xl:w-1/4">
            <div className="min-h-0 flex-1 overflow-y-auto pt-4 md:p-5 xl:p-6">
              {wide ? null : <OfflineNotice />}
              <RunOverview {...overview} />
            </div>
            {wide ? null : <RunNextAction {...overview} />}
          </div>
        )}
        <div
          className={
            wide || phoneStop
              ? "flex min-h-0 min-w-0 flex-1 flex-col"
              : "hidden"
          }
        >
          {children ?? (wide ? <AllDone onEndOfDay={onEndOfDay} /> : null)}
        </div>
        {wide ? <SoFar summary={overview.soFar} /> : null}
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
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pt-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:p-8">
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
