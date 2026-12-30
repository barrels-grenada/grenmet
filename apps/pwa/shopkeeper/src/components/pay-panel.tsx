"use client";

import { useStartAtTop } from "@barrelsgd/pwa-kit/lib/use-start-at-top";
import { useState } from "react";
import { lineLabel } from "@/components/products";
import { ALERT, BUTTON, BUTTON_QUIET, FIELD, NOTICE } from "@/components/ui";
import type { Cart } from "@/lib/cart";
import { cartTotal, lineTotal } from "@/lib/cart";
import { formatMoney, parseAmountMinor, quickTenders } from "@/lib/money";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";

/** What the till knows about the sale being taken. Owned by the till, so it survives leaving this screen. */
export interface SaleState {
  /** The server could not find the sale (a check answered 404): it may be edited, retried or cancelled. */
  readonly absent: boolean;
  readonly busy: boolean;
  /** A check is running. */
  readonly checking: boolean;
  /**
   * A send of this sale may have reached the server and the server has not yet
   * said whether it recorded it. Nothing about the sale can change until it does.
   */
  readonly locked: boolean;
  /** The sale exists but cannot be shown: the cashier checks Today, then confirms. */
  readonly notice: "recorded" | null;
  readonly problem: Problem | null;
}

export const IDLE_SALE: SaleState = {
  absent: false,
  busy: false,
  checking: false,
  locked: false,
  notice: null,
  problem: null,
};

/** What the cash step says under the field. */
function cashWords(
  tendered: number | null,
  total: number,
  cashText: string
): string {
  if (tendered === null) {
    return cashText.trim() === ""
      ? "Type the cash given, or tap an amount."
      : "Type an amount like 12.50.";
  }
  if (tendered < total) {
    return `Short by ${formatMoney(total - tendered)}.`;
  }
  return `Change ${formatMoney(tendered - total)}`;
}

interface PayPanelProps {
  readonly cart: Cart;
  readonly initialCash: string;
  readonly onBack: () => void;
  /** Forgets the sale (the server could not find it) and returns to the basket. */
  readonly onCancelSale: () => void;
  readonly onCheckAgain: () => void;
  /** The cashier checked Today: forget the sale and empty the basket. */
  readonly onConfirmRecorded: () => void;
  readonly onOpenToday: () => void;
  readonly onSubmit: (tenderedMinor: number, cashText: string) => void;
  readonly sale: SaleState;
}

/**
 * The cash step. Once a send may have left the phone, the server decides what
 * happened: the panel stays locked until a check of the sale says so, and the
 * cashier can always leave with a confirmation.
 */
export function PayPanel({
  cart,
  initialCash,
  onBack,
  onCancelSale,
  onCheckAgain,
  onConfirmRecorded,
  onOpenToday,
  onSubmit,
  sale,
}: PayPanelProps) {
  useStartAtTop();
  const total = cartTotal(cart);
  const [cash, setCash] = useState(initialCash);
  const { absent, busy, locked, notice, problem } = sale;

  const tendered = parseAmountMinor(cash);
  const short = tendered === null || tendered < total;

  function complete() {
    if (
      busy ||
      sale.checking ||
      locked ||
      tendered === null ||
      tendered < total
    ) {
      return;
    }
    onSubmit(tendered, cash);
  }

  if (notice || locked) {
    return (
      <LockedPanel
        onCheckAgain={onCheckAgain}
        onConfirmRecorded={onConfirmRecorded}
        onOpenToday={onOpenToday}
        sale={sale}
        total={total}
      />
    );
  }

  return (
    <section aria-labelledby="pay-title" className="flex flex-col gap-4">
      <h2 className="text-2xl font-semibold tracking-tight" id="pay-title">
        Take cash
      </h2>
      <ul className="divide-pwa-rule border-pwa-rule flex max-h-44 flex-col divide-y overflow-y-auto border-b">
        {cart.map((line) => (
          <li
            className="flex items-baseline justify-between gap-3 py-2"
            key={line.key}
          >
            <span className="min-w-0 break-words">
              {line.quantity} × {lineLabel(line)}
            </span>
            <span className="shrink-0 tabular-nums">
              {formatMoney(lineTotal(line))}
            </span>
          </li>
        ))}
      </ul>
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 font-bold">
        Total
        <span className="text-3xl tracking-tight tabular-nums">
          {formatMoney(total)}
        </span>
      </p>
      {absent ? (
        <p className={NOTICE} role="status">
          We can't find this sale on the server. You can change it, try again or
          cancel it.
        </p>
      ) : null}
      <label className="flex flex-col gap-1">
        <span className="text-pwa-muted text-sm">Cash given (XCD)</span>
        <input
          className={FIELD}
          inputMode="decimal"
          onChange={(event) => setCash(event.target.value)}
          value={cash}
        />
      </label>
      <ul className="grid grid-cols-2 gap-2 tabular-nums">
        {quickTenders(total).map((amount) => (
          <li key={amount}>
            <button
              className={`${BUTTON_QUIET} w-full px-2!`}
              onClick={() => setCash((amount / 100).toFixed(2))}
              type="button"
            >
              {amount === total ? "Exact " : ""}
              {formatMoney(amount)}
            </button>
          </li>
        ))}
      </ul>
      <p
        aria-live="polite"
        className={
          short
            ? NOTICE
            : "bg-pwa-surface rounded-xl px-4 py-3 text-2xl font-bold tabular-nums"
        }
        role="status"
      >
        {cashWords(tendered, total, cash)}
      </p>
      {problem ? (
        <p className={ALERT} role="alert">
          {problemMessage(problem)}
        </p>
      ) : null}
      {sale.checking ? (
        <p className={NOTICE} role="status">
          Still checking the last sale. You can complete this one when the check
          is done.
        </p>
      ) : null}
      <button
        className={`${BUTTON} min-h-14 w-full text-lg font-bold`}
        disabled={busy || sale.checking || short}
        onClick={complete}
        type="button"
      >
        {busy ? "Recording…" : "Complete sale"}
      </button>
      {absent ? (
        <button
          className={`${BUTTON_QUIET} w-full`}
          onClick={onCancelSale}
          type="button"
        >
          Cancel this sale
        </button>
      ) : null}
      <button
        className={`${BUTTON_QUIET} w-full`}
        disabled={busy}
        onClick={onBack}
        type="button"
      >
        Back to basket
      </button>
    </section>
  );
}

function statusWords(sale: SaleState): string {
  if (sale.notice) {
    return "This sale was recorded. Check Today.";
  }
  if (sale.checking || sale.busy) {
    return "Checking whether this sale was recorded…";
  }
  return "This sale may already be recorded. Check again before doing anything else.";
}

/** A sale that may exist: nothing can change until the server says whether it does. */
function LockedPanel({
  onCheckAgain,
  onConfirmRecorded,
  onOpenToday,
  sale,
  total,
}: {
  readonly onCheckAgain: () => void;
  readonly onConfirmRecorded: () => void;
  readonly onOpenToday: () => void;
  readonly sale: SaleState;
  readonly total: number;
}) {
  const [leaving, setLeaving] = useState(false);
  const { busy, checking, notice, problem } = sale;
  return (
    <section aria-labelledby="pay-title" className="flex flex-col gap-4">
      <h2 className="text-2xl font-semibold tracking-tight" id="pay-title">
        {notice ? "Sale recorded" : "Cash"}
      </h2>
      <p className="text-3xl font-semibold">{formatMoney(total)}</p>
      <p className={NOTICE} role="status">
        {statusWords(sale)}
      </p>
      {notice ? null : (
        <p className="text-pwa-muted text-sm">
          If you close the app before this is settled, look for the sale on
          Today.
        </p>
      )}
      {problem && !checking && !busy ? (
        <p className={ALERT} role="alert">
          {problemMessage(problem)}
        </p>
      ) : null}
      {notice ? null : (
        <button
          className={`${BUTTON} w-full`}
          disabled={checking || busy}
          onClick={onCheckAgain}
          type="button"
        >
          Check again
        </button>
      )}
      <button
        className={`${BUTTON_QUIET} w-full`}
        onClick={onOpenToday}
        type="button"
      >
        Open Today
      </button>
      {leaving ? (
        <>
          <p className={NOTICE}>
            Only do this once you have looked in Today and the sale is not
            there, or it is and you do not need it. The basket is emptied.
          </p>
          <button
            className={`${BUTTON_QUIET} w-full`}
            onClick={onConfirmRecorded}
            type="button"
          >
            Yes, start a new sale
          </button>
        </>
      ) : (
        <button
          className={`${BUTTON_QUIET} w-full`}
          onClick={() => setLeaving(true)}
          type="button"
        >
          I have checked: start a new sale
        </button>
      )}
    </section>
  );
}
