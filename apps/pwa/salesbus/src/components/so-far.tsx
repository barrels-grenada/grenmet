"use client";

import type {
  SalesbusRunSummary as RunSummary,
  SalesbusVisitPublic as Visit,
} from "@barrelsgd/api-client";
import { useCallback, useEffect, useState } from "react";
import { moneyText } from "@/lib/money";
import type { Outcome } from "@/lib/problems";

/**
 * The run's totals as the server adds them up, read again after each recorded
 * stop. Null while they are not known: an old total is never shown as today's.
 */
export function useSoFar(
  load: (runId: string) => Promise<Outcome<RunSummary>>,
  runId: string | null,
  /** The visits read or recorded for this run. Null until they arrive. */
  recorded: readonly Visit[] | null
): RunSummary | null {
  const [known, setKnown] = useState<{
    readonly recorded: readonly Visit[];
    readonly summary: RunSummary;
  } | null>(null);
  const read = useCallback(
    async (id: string, visits: readonly Visit[], isCurrent: () => boolean) => {
      const outcome = await load(id);
      if (outcome.ok && isCurrent()) {
        setKnown({ recorded: visits, summary: outcome.value });
      }
    },
    [load]
  );
  useEffect(() => {
    let current = true;
    if (runId !== null && recorded !== null) {
      void read(runId, recorded, () => current);
    }
    return () => {
      current = false;
    };
  }, [read, recorded, runId]);
  return known?.summary.run_id === runId && known.recorded === recorded
    ? known.summary
    : null;
}

/** One number with what it is under it. */
export function Total({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  return (
    <div className="flex flex-col-reverse justify-end">
      <dt className="text-pwa-muted text-base">{label}</dt>
      <dd className="text-2xl font-bold tracking-tight tabular-nums">
        {value}
      </dd>
    </div>
  );
}

/** What was sold and taken so far, beside the open stop on a wide screen. */
export function SoFar({ summary }: { readonly summary: RunSummary | null }) {
  return (
    <aside
      aria-labelledby="so-far-title"
      className="bg-pwa-surface border-pwa-rule hidden w-[23%] max-w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l p-6 xl:flex"
    >
      <h2 className="text-xl font-bold" id="so-far-title">
        Today so far
      </h2>
      {summary === null ? (
        <p className="text-pwa-muted text-base">The totals are not in yet.</p>
      ) : (
        <>
          <dl className="flex flex-wrap gap-x-6 gap-y-2">
            <Total
              label="sales, XCD"
              value={moneyText(summary.sales_total_minor)}
            />
            <Total
              label="cash, XCD"
              value={moneyText(summary.cash_collected_minor)}
            />
          </dl>
          {summary.products.length === 0 ? (
            <p className="text-pwa-muted text-base">Nothing sold yet.</p>
          ) : (
            <ul className="divide-pwa-rule border-pwa-rule flex flex-col divide-y border-t">
              {summary.products.map((product) => (
                <li
                  className="flex items-baseline justify-between gap-3 py-3 text-base"
                  key={product.product_id}
                >
                  <span className="min-w-0 break-words">
                    {product.base_quantity} × {product.product_name}
                  </span>
                  <span className="shrink-0 font-bold tabular-nums">
                    {moneyText(product.amount_minor)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </aside>
  );
}
