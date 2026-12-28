"use client";

import { NoConnection } from "@barrelsgd/pwa-kit/components/no-connection";
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import { useBackOnline } from "@barrelsgd/pwa-kit/lib/use-online";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatSoldAt, ReceiptView } from "@/components/receipt-view";
import { ALERT, BUTTON, BUTTON_QUIET, NOTICE } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import type { Problem } from "@/lib/problems";
import { problemMessage, voidProblemMessage } from "@/lib/problems";
import { voidSlot } from "@/lib/sale-attempt";
import type { DaySales, Receipt } from "@/lib/sales-api";
import { getSale, loadDay, voidSale } from "@/lib/sales-api";
import type { ShopSession } from "@/lib/session";
import { browserLocalStorage } from "@/lib/session";

interface TodayScreenProps {
  readonly businessId: string;
  readonly businessName: string;
  readonly session: ShopSession;
}

/** Today's sales and total. Tap a row for its receipt; void it there. */
export function TodayScreen({
  businessId,
  businessName,
  session,
}: TodayScreenProps) {
  const [day, setDay] = useState<DaySales | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Receipt | null>(null);
  const [more, setMore] = useState(false);
  const [pages, setPages] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    setProblem(null);
    const outcome = await loadDay(session, businessId, 1);
    setLoading(false);
    if (outcome.ok) {
      setPages(1);
      setDay(outcome.value);
    } else {
      setProblem(outcome.problem);
    }
  }, [session, businessId]);

  useEffect(() => {
    void load();
  }, [load]);
  useBackOnline(load);
  useBackStep(selected !== null, () => setSelected(null));

  async function loadMore() {
    if (!day) {
      return;
    }
    setMore(true);
    const nextPage = pages + 1;
    const outcome = await loadDay(session, businessId, nextPage);
    setMore(false);
    if (outcome.ok) {
      // New sales shift the pages, so a row may come twice: keep each sale once.
      const seen = new Set(day.sales.map((sale) => sale.id));
      const fresh = outcome.value.sales.filter((sale) => !seen.has(sale.id));
      setPages(nextPage);
      setDay({ ...outcome.value, sales: [...day.sales, ...fresh] });
    } else {
      setProblem(outcome.problem);
    }
  }

  if (selected) {
    return (
      <SaleDetail
        businessId={businessId}
        businessName={businessName}
        onBack={() => setSelected(null)}
        onVoided={() => {
          setSelected(null);
          void load();
        }}
        receipt={selected}
        session={session}
      />
    );
  }

  if (day === null && problem?.kind === "no-signal") {
    return <NoConnection app="Shop Keeper" onRetry={load} />;
  }

  return (
    <section aria-labelledby="today-title" className="flex flex-col gap-4">
      <h2 className="text-2xl font-semibold tracking-tight" id="today-title">
        Today
      </h2>
      {problem ? (
        <div className="flex flex-col gap-3">
          <p className={ALERT} role="alert">
            {problemMessage(problem)}
          </p>
          <button className={BUTTON} onClick={() => void load()} type="button">
            Try again
          </button>
        </div>
      ) : null}
      {loading && day === null && !problem ? (
        <p className="text-pwa-muted text-base" role="status">
          Loading today's sales…
        </p>
      ) : null}
      {day ? (
        <>
          <div className="bg-pwa-surface flex flex-col gap-1 rounded-lg p-4">
            <p className="text-pwa-muted text-sm">Takings today</p>
            <p className="text-3xl font-semibold">
              {formatMoney(day.totalMinor)}
            </p>
            <p className="text-pwa-muted text-sm">
              {day.saleCount} {day.saleCount === 1 ? "sale" : "sales"}
              {day.voidCount > 0 ? `, ${day.voidCount} voided` : ""}
            </p>
          </div>
          {day.sales.length === 0 ? (
            <p className={NOTICE} role="status">
              No sales yet today.
            </p>
          ) : (
            <ul className="divide-pwa-rule flex flex-col divide-y">
              {day.sales.map((sale) => (
                <li key={sale.id}>
                  <button
                    className="flex min-h-14 w-full items-center justify-between gap-3 py-2 text-left"
                    onClick={() => setSelected(sale)}
                    type="button"
                  >
                    <span className="flex flex-col">
                      <span className="font-semibold">
                        Receipt {sale.receipt_number}
                        {sale.kind === "void" ? " (void)" : ""}
                        {sale.voided_by_sale_id ? " (voided)" : ""}
                      </span>
                      <span className="text-pwa-muted text-sm">
                        {formatSoldAt(sale.sold_at)}
                      </span>
                    </span>
                    <span className="shrink-0 font-semibold">
                      {formatMoney(sale.total_minor, sale.currency)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {day.sales.length < day.count ? (
            <button
              className={BUTTON_QUIET}
              disabled={more}
              onClick={() => void loadMore()}
              type="button"
            >
              {more ? "Loading…" : "Show more"}
            </button>
          ) : null}
          <button
            className={BUTTON_QUIET}
            disabled={loading}
            onClick={() => void load()}
            type="button"
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </>
      ) : null}
    </section>
  );
}

interface SaleDetailProps {
  readonly businessId: string;
  readonly businessName: string;
  readonly onBack: () => void;
  readonly onVoided: () => void;
  readonly receipt: Receipt;
  readonly session: ShopSession;
}

interface VoidState {
  /** The server has no record of the void: it may be tried again or forgotten. */
  readonly absent: boolean;
  readonly busy: boolean;
  readonly checking: boolean;
  /** A void may have reached the server and it has not said whether it recorded it. */
  readonly locked: boolean;
  readonly problem: Problem | null;
}

const IDLE_VOID: VoidState = {
  absent: false,
  busy: false,
  checking: false,
  locked: false,
  problem: null,
};

/**
 * A receipt from today, with a confirmed void. Once a void may have left the phone
 * it keeps its id and the server decides: the original sale says whether it was voided.
 */
function SaleDetail({
  businessId,
  businessName,
  onBack,
  onVoided,
  receipt,
  session,
}: SaleDetailProps) {
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [slot] = useState(() =>
    voidSlot(browserLocalStorage(), session.userId(), businessId, receipt.id)
  );
  const [state, setState] = useState<VoidState>(() =>
    slot.current ? { ...IDLE_VOID, locked: true, checking: true } : IDLE_VOID
  );
  const working = useRef(false);
  // Why the server refused the void (403 or 409), shown once a check has answered.
  const refusal = useRef<Problem | null>(null);
  // The parent passes a new function each render; the checks must not re-run for that.
  const finished = useRef(onVoided);
  finished.current = onVoided;
  const voidable =
    receipt.kind === "sale" && receipt.voided_by_sale_id === null;

  const reconcile = useCallback(async () => {
    if (!slot.current || working.current) {
      return;
    }
    working.current = true;
    setState((now) => ({
      ...now,
      locked: true,
      checking: true,
      problem: null,
    }));
    const outcome = await getSale(session, businessId, receipt.id);
    working.current = false;
    if (slot.current === null) {
      return;
    }
    if (outcome.kind === "ok" && outcome.receipt.voided_by_sale_id !== null) {
      slot.current = null;
      finished.current();
    } else if (outcome.kind === "ok") {
      setState({ ...IDLE_VOID, absent: true, problem: refusal.current });
    } else if (outcome.kind === "http" && outcome.status === 404) {
      slot.current = null;
      setState({ ...IDLE_VOID, problem: { kind: "not-found" } });
    } else {
      setState({
        ...IDLE_VOID,
        locked: true,
        problem:
          outcome.kind === "unreadable" ? { kind: "failed" } : outcome.problem,
      });
    }
  }, [slot, session, businessId, receipt.id]);

  useEffect(() => {
    if (slot.current) {
      void reconcile();
    }
    const again = () => {
      if (slot.current) {
        void reconcile();
      }
    };
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [slot, reconcile]);

  async function confirmVoid() {
    if (working.current) {
      return;
    }
    working.current = true;
    setConfirming(false);
    const existing = slot.current;
    // Written BEFORE the request leaves: from here the void may exist.
    slot.current = { voidId: existing?.voidId ?? crypto.randomUUID() };
    setState({ ...IDLE_VOID, locked: true, busy: true });
    const outcome = await voidSale(session, businessId, {
      saleId: receipt.id,
      voidId: slot.current.voidId,
    });
    working.current = false;
    refusal.current =
      outcome.kind === "http" &&
      (outcome.status === 403 || outcome.status === 409)
        ? outcome.problem
        : null;
    if (outcome.kind === "ok") {
      slot.current = null;
      finished.current();
      return;
    }
    if (
      existing === null &&
      outcome.kind === "http" &&
      (outcome.status === 400 || outcome.status === 422)
    ) {
      slot.current = null;
      setState({ ...IDLE_VOID, problem: outcome.problem });
      return;
    }
    setState({ ...IDLE_VOID, locked: true });
    await reconcile();
  }

  function forget() {
    slot.current = null;
    refusal.current = null;
    setLeaving(false);
    setConfirming(false);
    setState(IDLE_VOID);
  }

  return (
    <div className="flex flex-col gap-4">
      <button
        className="text-pwa-accent min-h-11 self-start font-semibold"
        onClick={onBack}
        type="button"
      >
        Back to today
      </button>
      <ReceiptView businessName={businessName} receipt={receipt} />
      {state.locked ? (
        <div className="flex flex-col gap-3">
          <p className={NOTICE} role="status">
            {state.checking || state.busy
              ? "Checking whether this void went through…"
              : "This void may already be recorded. Check again before doing anything else."}
          </p>
          {state.problem && !state.checking && !state.busy ? (
            <p className={ALERT} role="alert">
              {voidProblemMessage(state.problem)}
            </p>
          ) : null}
          <button
            className={BUTTON}
            disabled={state.checking || state.busy}
            onClick={() => void reconcile()}
            type="button"
          >
            Check again
          </button>
          {leaving ? (
            <>
              <p className={NOTICE}>
                Only do this once you have looked at the sale and know whether
                it is voided.
              </p>
              <button className={BUTTON_QUIET} onClick={forget} type="button">
                Yes, forget this void
              </button>
            </>
          ) : (
            <button
              className={BUTTON_QUIET}
              onClick={() => setLeaving(true)}
              type="button"
            >
              I have checked: forget this void
            </button>
          )}
        </div>
      ) : null}
      {state.problem && !state.locked ? (
        <p className={ALERT} role="alert">
          {voidProblemMessage(state.problem)}
        </p>
      ) : null}
      {state.absent ? (
        <p className={NOTICE} role="status">
          The server has no record of this void, so the sale is still on the
          books.
        </p>
      ) : null}
      {voidable && !state.locked && !confirming ? (
        <button
          className={BUTTON_QUIET}
          onClick={() => setConfirming(true)}
          type="button"
        >
          Void this sale
        </button>
      ) : null}
      {voidable && !state.locked && confirming ? (
        <fieldset aria-label="Confirm void" className="flex flex-col gap-3">
          <p className={NOTICE}>
            Void receipt {receipt.receipt_number} for{" "}
            {formatMoney(receipt.total_minor, receipt.currency)}? This takes it
            off today's total and cannot be undone.
          </p>
          <button
            className={BUTTON}
            onClick={() => void confirmVoid()}
            type="button"
          >
            Yes, void the sale
          </button>
          <button
            className={BUTTON_QUIET}
            onClick={() => setConfirming(false)}
            type="button"
          >
            Keep the sale
          </button>
        </fieldset>
      ) : null}
    </div>
  );
}
