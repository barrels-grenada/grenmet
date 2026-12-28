"use client";

import type {
  SalesbusRunPublic as Run,
  SalesbusRunSummary as RunSummary,
} from "@barrelsgd/api-client";
import { useBackOnline } from "@barrelsgd/pwa-kit/lib/use-online";
import { useCallback, useEffect, useState } from "react";
import {
  Empty,
  Loading,
  ProblemNotice,
  SECONDARY_BUTTON,
} from "@/components/notice";
import { formatMoney } from "@/lib/money";
import type { Problem } from "@/lib/problems";

interface DayProps {
  /** Reads one run's summary; the totals come from the server, never added up here. */
  readonly load: (
    runId: string
  ) => Promise<
    | { readonly ok: true; readonly value: RunSummary }
    | { readonly ok: false; readonly problem: Problem }
  >;
  readonly runs: Run[];
}

/** End of day: totals by product and the cash collected, for each run today. */
export function DayScreen({ load, runs }: DayProps) {
  if (runs.length === 0) {
    return <Empty>No run today yet. Start one on the Today tab.</Empty>;
  }
  return (
    <section className="flex flex-col gap-5">
      <h2 className="text-2xl font-semibold tracking-tight">End of day</h2>
      {runs.map((run) => (
        <SummaryCard key={run.id} load={load} run={run} />
      ))}
    </section>
  );
}

function SummaryCard({
  load,
  run,
}: {
  readonly load: DayProps["load"];
  readonly run: Run;
}) {
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  const refresh = useCallback(async () => {
    setProblem(null);
    const outcome = await load(run.id);
    if (outcome.ok) {
      setSummary(outcome.value);
    } else {
      setProblem(outcome.problem);
    }
  }, [load, run.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useBackOnline(refresh);

  if (problem) {
    return <ProblemNotice onRetry={() => void refresh()} problem={problem} />;
  }
  if (summary === null) {
    return <Loading what="the totals" />;
  }
  return (
    <article className="border-pwa-rule flex flex-col gap-4 rounded-xl border-2 p-4">
      <h3 className="text-xl font-semibold break-words">{run.route_name}</h3>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Figure label="Stops visited" value={String(summary.visited_count)} />
        <Figure label="Stops skipped" value={String(summary.skipped_count)} />
        <Figure label="Sales" value={formatMoney(summary.sales_total_minor)} />
        <Figure
          label="Cash taken"
          value={formatMoney(summary.cash_collected_minor)}
        />
      </dl>
      {summary.products.length === 0 ? (
        <p className="text-pwa-muted text-lg">Nothing sold yet.</p>
      ) : (
        <ul className="divide-pwa-rule flex flex-col divide-y">
          {summary.products.map((product) => (
            <li
              className="flex items-center justify-between gap-3 py-3 text-lg"
              key={product.product_id}
            >
              <span className="min-w-0 font-semibold break-words">
                {product.product_name} × {product.base_quantity}
              </span>
              <span className="shrink-0">
                {formatMoney(product.amount_minor)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <button
        className={SECONDARY_BUTTON}
        onClick={() => void refresh()}
        type="button"
      >
        Refresh totals
      </button>
    </article>
  );
}

function Figure({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  return (
    <div className="bg-pwa-surface rounded-xl p-3">
      <dt className="text-pwa-muted text-sm">{label}</dt>
      <dd className="text-xl font-semibold break-words">{value}</dd>
    </div>
  );
}
