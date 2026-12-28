"use client";

import type { SalesbusVisitPublic as Visit } from "@barrelsgd/api-client";
import { OfflineNotice } from "@barrelsgd/pwa-kit/components/no-connection";
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import { useStartAtTop } from "@barrelsgd/pwa-kit/lib/use-start-at-top";
import type { ReactNode } from "react";
import { StopHeader } from "@/components/stop-header";
import { formatMoney } from "@/lib/money";
import type { ProductChoice } from "@/lib/van-api";

/** A stop that is behind the driver, as the server recorded it. Nothing to change. */
export function StopRecord({
  beside,
  label,
  onClose,
  place,
  products,
  visit,
}: {
  /** It stands beside the route, so there is nothing to go back from. */
  readonly beside: boolean;
  readonly label: string;
  readonly onClose: () => void;
  readonly place: string;
  readonly products: readonly ProductChoice[];
  readonly visit: Visit;
}) {
  useBackStep(!beside, onClose);
  useStartAtTop();
  const nameOf = (id: string) =>
    products.find((product) => product.id === id)?.name ?? "A product";
  const total = visit.lines.reduce(
    (sum, line) => sum + line.line_total_minor,
    0
  );
  return (
    <section className="flex flex-1 flex-col md:min-h-0">
      <StopHeader
        label={label}
        onBack={beside ? null : onClose}
        place={`${place}, ${visit.outcome === "visited" ? "done" : "skipped"}`}
      >
        {beside ? null : <OfflineNotice />}
      </StopHeader>
      <div className="flex flex-col gap-4 py-4 text-lg md:min-h-0 md:flex-1 md:overflow-y-auto md:px-8">
        {visit.outcome === "skipped" ? (
          <p className="break-words">
            {visit.skip_reason
              ? `Skipped: ${visit.skip_reason}`
              : "Skipped, without a reason."}
          </p>
        ) : (
          <>
            {visit.lines.length === 0 ? (
              <p className="text-pwa-muted">Nothing sold here.</p>
            ) : (
              <ul className="divide-pwa-rule border-pwa-rule flex flex-col divide-y border-b">
                {visit.lines.map((line) => (
                  <li
                    className="flex items-baseline justify-between gap-3 py-3"
                    key={`${line.product_id}.${line.unit_id ?? ""}.${line.unit_price_minor}`}
                  >
                    <span className="min-w-0 break-words">
                      {line.quantity} × {nameOf(line.product_id)}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">
                      {formatMoney(line.line_total_minor)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <dl className="flex flex-col gap-2">
              <Row label="Sold here">{formatMoney(total)}</Row>
              <Row label="Cash taken">
                {visit.cash_collected_minor === null
                  ? "Not written down"
                  : formatMoney(visit.cash_collected_minor)}
              </Row>
            </dl>
            {visit.note ? (
              <p className="break-words">Note: {visit.note}</p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

function Row({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt>{label}</dt>
      <dd className="font-bold tabular-nums">{children}</dd>
    </div>
  );
}
