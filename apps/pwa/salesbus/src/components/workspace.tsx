"use client";

import type {
  SalesbusRoutePublic as Route,
  SalesbusRunPublic as Run,
  SalesbusVisitPublic as Visit,
} from "@barrelsgd/api-client";
import { useCallback, useEffect, useState } from "react";
import { DayScreen } from "@/components/day-screen";
import { Loading, ProblemNotice } from "@/components/notice";
import { OfficeScreen } from "@/components/office-screen";
import { StopScreen } from "@/components/stop-screen";
import { TodayScreen } from "@/components/today-screen";
import { grenadaToday } from "@/lib/money";
import type { Problem } from "@/lib/problems";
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

type Tab = "today" | "day" | "routes";

const TAB_WORDS: Record<Tab, string> = {
  today: "Today",
  day: "End of day",
  routes: "Routes",
};

interface WorkspaceProps {
  readonly business: BusinessChoice;
  readonly onSessionEnded: () => void;
  readonly session: VanSession;
}

interface Loaded {
  readonly products: ProductChoice[];
  readonly routes: Route[];
  readonly runs: Run[];
}

/** One business's Salesbus: Today, End of day and Routes, one screen at a time. */
export function Workspace({
  business,
  onSessionEnded,
  session,
}: WorkspaceProps) {
  const [tab, setTab] = useState<Tab>("today");
  const [data, setData] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [stop, setStop] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
      } else {
        fail(outcome.problem);
      }
    },
    [session, business.id, fail]
  );

  const load = useCallback(async () => {
    setProblem(null);
    setData(null);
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
    setData({
      routes: routes.value,
      runs: runs.value,
      products: products.value,
    });
    const only = runs.value.length === 1 ? (runs.value[0] ?? null) : null;
    if (only) {
      setRunId(only.id);
      await loadVisits(only.id);
    }
  }, [session, business.id, fail, loadVisits]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = data?.runs.find((row) => row.id === runId) ?? null;

  async function openRun(next: Run) {
    setRunId(next.id);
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

  if (problem) {
    return <ProblemNotice onRetry={() => void load()} problem={problem} />;
  }
  if (data === null) {
    return <Loading what="your routes" />;
  }

  const stopLabel = run?.stops.find((row) => row.id === stop)?.label ?? "";

  return (
    <div className="flex flex-col gap-5">
      <p className="text-lg font-semibold break-words">{business.name}</p>
      {stop !== null && run ? (
        <StopScreen
          label={stopLabel}
          onCancel={() => setStop(null)}
          onSaved={(visit) => {
            setVisits((current) => [
              ...current.filter((row) => row.stop_id !== visit.stop_id),
              visit,
            ]);
            setStop(null);
          }}
          products={data.products}
          save={(visit) => recordVisit(session, business.id, run.id, visit)}
          stopId={stop}
        />
      ) : (
        <>
          <nav aria-label="Sections" className="grid grid-cols-3 gap-2">
            {(Object.keys(TAB_WORDS) as Tab[]).map((name) => (
              <button
                aria-current={tab === name ? "page" : undefined}
                className={
                  tab === name
                    ? "bg-pwa-accent text-pwa-on-accent min-h-12 rounded-xl text-base font-semibold"
                    : "border-pwa-rule min-h-12 rounded-xl border-2 text-base font-semibold"
                }
                key={name}
                onClick={() => setTab(name)}
                type="button"
              >
                {TAB_WORDS[name]}
              </button>
            ))}
          </nav>
          {tab === "today" ? (
            <TodayScreen
              busy={busy}
              onBack={() => setRunId(null)}
              onEndOfDay={() => setTab("day")}
              onOpenRun={(next) => void openRun(next)}
              onOpenStop={setStop}
              onStart={(route) => void start(route)}
              routes={data.routes}
              run={run}
              runs={data.runs}
              visits={visits}
            />
          ) : null}
          {tab === "day" ? (
            <DayScreen
              load={(id) => getSummary(session, business.id, id)}
              runs={data.runs}
            />
          ) : null}
          {tab === "routes" ? (
            <OfficeScreen
              create={(input) => createRoute(session, business.id, input)}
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
        </>
      )}
    </div>
  );
}
