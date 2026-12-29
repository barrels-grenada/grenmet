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
import { Loading, ProblemNotice, SECONDARY_BUTTON } from "@/components/notice";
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
import type { DatedStop, Drafts, StopDraft } from "@/lib/drafts";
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
}

interface DatedRuns {
  readonly date: string;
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
  const [tab, setTab] = useState<Tab>("today");
  const [data, setData] = useState<Loaded | null>(null);
  const lastCatalogueRead = useRef(0);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [earlierStop, setEarlierStop] = useState<DatedStop | null>(null);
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

  const { datedRuns, loadRuns, rememberRun, run, setRunId } = useDatedRuns(
    session,
    business.id,
    fail
  );
  const { saveVisit, savingStop } = useStopSaves(session, business.id);

  const loadCatalogue = useCallback(
    async (shouldDefer?: () => boolean) => {
      const turn = ++lastCatalogueRead.current;
      const [routes, products] = await Promise.all([
        listRoutes(session, business.id),
        listProducts(session, business.id),
      ]);
      if (turn !== lastCatalogueRead.current || shouldDefer?.()) {
        return;
      }
      if (!routes.ok) {
        fail(routes.problem);
        return;
      }
      if (!products.ok) {
        fail(products.problem);
        return;
      }
      setData((current) => ({
        read: (current?.read ?? 0) + 1,
        routes: routes.value,
        products: products.value,
      }));
    },
    [session, business.id, fail]
  );

  const load = useCallback(async () => {
    setProblem(null);
    await Promise.all([loadCatalogue(), loadRuns()]);
  }, [loadCatalogue, loadRuns]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeRunId = run?.id ?? null;
  const { visits, clearVisits, addVisit } = useRecordedVisits({
    runId: activeRunId,
    revision: data?.read,
    session,
    businessId: business.id,
    drafts,
    fail,
  });
  const [openStop, setStop] = useStopSelection(wide, tab, run, visits);
  useReadAgain(loadCatalogue, loadRuns, {
    counting: () =>
      earlierStop
        ? drafts.typed(earlierStop.runId, earlierStop.stopId)
        : run !== null && openStop !== null && drafts.typed(run.id, openStop),
    failed: problem !== null,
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

  function closeEarlierStop(stopId: string) {
    setEarlierStop((current) => (current?.stopId === stopId ? null : current));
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
    if (rememberRun(started)) {
      openRun(started);
    }
  }

  const head = top({ current: tab, items: TABS, onTab: setTab });
  if (problem) {
    return (
      <Page head={head}>
        <NotRead kept={drafts.any()} onRetry={load} problem={problem} />
      </Page>
    );
  }
  if (
    data === null ||
    datedRuns === null ||
    (tab === "today" && run && visits === null)
  ) {
    return (
      <Page head={head}>
        <Loading what="your routes" />
      </Page>
    );
  }

  if (tab === "today" && earlierStop) {
    return (
      <StopScreen
        beside={false}
        draft={drafts.stop(earlierStop.runId, earlierStop.stopId)}
        key={earlierStop.stopId}
        label={earlierStop.label}
        onCancel={() => setEarlierStop(null)}
        onSaved={() => closeEarlierStop(earlierStop.stopId)}
        place={`Run from ${earlierStop.runDate}`}
        products={data.products}
        runDate={earlierStop.runDate}
        save={(visit) => saveVisit(earlierStop.runId, visit)}
        saving={savingStop(earlierStop.runId, earlierStop.stopId)}
        stopId={earlierStop.stopId}
      />
    );
  }

  const review =
    tab === "today" ? (
      <EarlierStops
        datedRuns={datedRuns}
        drafts={drafts}
        onOpen={setEarlierStop}
      />
    ) : null;

  if (tab === "today" && run && visits) {
    return (
      <TodayRun
        head={head}
        onBack={otherRoutes ? closeRun : null}
        onEndOfDay={() => setTab("day")}
        onOpenStop={setStop}
        openStop={openStop}
        review={review}
        run={run}
        soFar={soFar}
        visits={visits}
        wide={wide}
      >
        {openStop === null ? null : (
          <OneStop
            beside={wide}
            draft={drafts.stop(run.id, openStop)}
            key={`${run.id}.${openStop}.${data.read}`}
            onClose={() => setStop(null)}
            onSaved={(visit) => {
              addVisit(visit);
              closeEarlierStop(visit.stop_id);
              setStop((current) =>
                current === visit.stop_id ? null : current
              );
            }}
            products={data.products}
            run={run}
            save={(visit) => saveVisit(run.id, visit)}
            saving={savingStop(run.id, openStop)}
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
      {review}
      {tab === "today" ? (
        <RoutePicker
          busy={busy}
          onOpenRun={openRun}
          onStart={(route) => void start(route)}
          routes={data.routes}
          runs={datedRuns.runs}
        />
      ) : null}
      {tab === "day" ? (
        <DayScreen load={summaryOf} runs={datedRuns.runs} />
      ) : null}
      {tab === "routes" ? (
        <OfficeScreen
          create={(input) => createRoute(session, business.id, input)}
          draft={drafts.route}
          onCreated={(route) =>
            setData(
              (current) =>
                current && {
                  ...current,
                  routes: upsertRoute(current.routes, route),
                }
            )
          }
          routes={data.routes}
        />
      ) : null}
    </Page>
  );
}

function upsertRoute(routes: Route[], route: Route) {
  return routes.some((row) => row.id === route.id)
    ? routes.map((row) => (row.id === route.id ? route : row))
    : [...routes, route];
}

function EarlierStops({
  datedRuns,
  drafts,
  onOpen,
}: {
  readonly datedRuns: DatedRuns;
  readonly drafts: Drafts;
  readonly onOpen: (stop: DatedStop) => void;
}) {
  const ids = new Set(datedRuns.runs.map((row) => row.id));
  return drafts.earlierStops(datedRuns.date, ids).map((stop) => (
    <button
      className={SECONDARY_BUTTON}
      key={`${stop.runId}.${stop.stopId}`}
      onClick={() => onOpen(stop)}
      type="button"
    >
      Review {stop.label} from {stop.runDate}
    </button>
  ));
}

function useDatedRuns(
  session: VanSession,
  businessId: string,
  fail: (problem: Problem) => void
) {
  const [datedRuns, setDatedRuns] = useState<DatedRuns | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const lastRead = useRef(0);
  const loadedDate = useRef<string | null>(null);
  const loadRuns = useCallback(async () => {
    const date = grenadaToday();
    if (loadedDate.current !== date) {
      setDatedRuns(null);
    }
    const turn = ++lastRead.current;
    const runs = await listRuns(session, businessId, date);
    if (turn !== lastRead.current) {
      return;
    }
    if (!runs.ok) {
      fail(runs.problem);
      return;
    }
    if (loadedDate.current !== date) {
      setRunId(runs.value.length === 1 ? (runs.value[0]?.id ?? null) : null);
      loadedDate.current = date;
    }
    setDatedRuns({ date, runs: runs.value });
  }, [session, businessId, fail]);

  function rememberRun(started: Run) {
    if (loadedDate.current !== datedRuns?.date) {
      return false;
    }
    setDatedRuns(
      (current) =>
        current && {
          ...current,
          runs: [
            ...current.runs.filter((row) => row.id !== started.id),
            started,
          ],
        }
    );
    return true;
  }

  return {
    datedRuns,
    loadRuns,
    rememberRun,
    run: datedRuns?.runs.find((row) => row.id === runId) ?? null,
    setRunId,
  };
}

/** A stop stays locked if the driver opens another screen while saving it. */
function useStopSaves(session: VanSession, businessId: string) {
  const [waiting, setWaiting] = useState<readonly string[]>([]);
  const keyOf = (runId: string, stopId: string) => `${runId}.${stopId}`;
  return {
    async saveVisit(runId: string, visit: SalesbusVisitCreate) {
      const key = keyOf(runId, visit.stop_id);
      setWaiting((current) => [...current, key]);
      try {
        return await recordVisit(session, businessId, runId, visit);
      } finally {
        setWaiting((current) => current.filter((row) => row !== key));
      }
    },
    savingStop: (runId: string, stopId: string) =>
      waiting.includes(keyOf(runId, stopId)),
  };
}

function useStopSelection(
  wide: boolean,
  tab: Tab,
  run: Run | null,
  visits: Visit[] | null
) {
  const today = tab === "today";
  const next =
    today && run && visits ? (nextStop(run, visits)?.id ?? null) : null;
  const runId = run?.id ?? null;
  const [stop, setStop] = useState<string | null>(null);
  const [wasWide, setWasWide] = useState(wide);
  const [previousRun, setPreviousRun] = useState(runId);
  if (previousRun !== runId) {
    setPreviousRun(runId);
    setStop(null);
  }
  // The stop the wide layout opened for the driver stays open on rotation.
  if (wasWide !== wide) {
    setWasWide(wide);
    if (!wide && stop === null) {
      setStop(next);
    }
  }
  const shown = stop ?? (wide ? next : null);
  return [today ? shown : null, setStop] as const;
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
 * Back online, refresh today's runs right away. Prices wait until the driver
 * closes the stop they were working on.
 */
function useReadAgain(
  loadCatalogue: (shouldDefer: () => boolean) => Promise<void>,
  loadRuns: () => Promise<void>,
  {
    counting,
    failed,
  }: {
    readonly counting: () => boolean;
    /** The screen that says so tries again itself. */
    readonly failed: boolean;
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
      void loadCatalogue(defer);
    }
  }, [loadCatalogue]);
  useBackOnline(() => {
    if (!failed) {
      void loadRuns();
      refresh();
    }
  });
  useEffect(() => {
    if (later.current && !isCounting.current()) {
      refresh();
    }
  });
}

/**
 * Today's run. On a phone the route, or the open stop instead of it. With room the
 * route, the stop and (on a computer) the totals stand side by side.
 */
function TodayRun({
  children,
  head,
  review,
  ...overview
}: ComponentProps<typeof RunOverview> & {
  /** The open stop. */
  readonly children: ReactNode;
  readonly head: ReactNode;
  readonly onEndOfDay: () => void;
  readonly review: ReactNode;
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
              {review}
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
  saving,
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
  readonly saving: boolean;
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
      runDate={run.run_date}
      save={save}
      saving={saving}
      stopId={stopId}
    />
  );
}
