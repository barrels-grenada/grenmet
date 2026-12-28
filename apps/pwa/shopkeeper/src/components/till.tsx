"use client";

import type { AppTabs } from "@barrelsgd/pwa-kit/components/app-bar";
import { DraftNotice } from "@barrelsgd/pwa-kit/components/draft-notice";
import {
  NoConnection,
  OfflineNotice,
} from "@barrelsgd/pwa-kit/components/no-connection";
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import { useBackOnline } from "@barrelsgd/pwa-kit/lib/use-online";
import { useStartAtTop } from "@barrelsgd/pwa-kit/lib/use-start-at-top";
import { useWide } from "@barrelsgd/pwa-kit/lib/use-wide";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BasketBar, BasketPane } from "@/components/basket";
import { InstallAfterSale } from "@/components/install-after-sale";
import type { SaleState } from "@/components/pay-panel";
import { IDLE_SALE, PayPanel } from "@/components/pay-panel";
import { Products } from "@/components/products";
import { ReceiptView } from "@/components/receipt-view";
import { TodayScreen } from "@/components/today-screen";
import { ALERT, BUTTON, NOTICE } from "@/components/ui";
import type { Cart } from "@/lib/cart";
import { toSaleBody } from "@/lib/cart";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import { saleSlot } from "@/lib/sale-attempt";
import type { Catalogue, Receipt } from "@/lib/sales-api";
import { getSale, loadCatalogue, recordSale } from "@/lib/sales-api";
import type { ShopSession } from "@/lib/session";
import { browserLocalStorage } from "@/lib/session";
import type { BusinessChoice } from "@/lib/shop-api";
import { useBasket } from "@/lib/use-basket";

type View =
  | { readonly name: "sell" }
  | {
      readonly name: "receipt";
      /** The sale was changed after an earlier send, and a check found this receipt. */
      readonly mayDiffer: boolean;
      readonly receipt: Receipt;
    }
  | { readonly name: "today" };

/** Shown above a receipt found by a check after the cashier changed the sale. */
export const RECEIPT_MAY_DIFFER =
  "This is the sale the server recorded. It may not include your last change, so check the items and the cash.";

interface TillProps {
  readonly business: BusinessChoice;
  /** Told whenever a sale may exist, so sign-out can wait too. */
  readonly onPending?: (pending: boolean) => void;
  readonly session: ShopSession;
  /** Draws the top line with these screens in it, and what stands under it. */
  readonly top: (tabs: AppTabs<"sell" | "today">) => ReactNode;
}

/**
 * The till for one business: Sell and Today, a receipt after each sale. The
 * basket and the sale in flight live here, so switching tabs loses neither.
 */
export function Till({ business, onPending, session, top }: TillProps) {
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // A sale that may already exist is restored from localStorage (it survives an app restart), and
  // counts as sent: the server is asked about it before anything else happens.
  const [slot] = useState(() =>
    saleSlot(browserLocalStorage(), session.userId(), business.id)
  );
  const basket = useBasket({
    businessId: business.id,
    catalogue,
    slot,
    userId: session.userId(),
  });
  const { cart, change: changeCart, check: checkBasket } = basket;
  const [paying, setPaying] = useState(() => slot.current !== null);
  const [view, setView] = useState<View>({ name: "sell" });
  const [sale, setSale] = useState<SaleState>(() =>
    slot.current ? { ...IDLE_SALE, locked: true, checking: true } : IDLE_SALE
  );
  // One send or check at a time, whatever React has rendered yet. The work lives
  // here, not in the cash screen, so a tab switch cannot lose an answer.
  const sending = useRef(false);
  const checking = useRef(false);

  /** Done: the sale is on the server, so show its receipt and forget the attempt. */
  const finish = useCallback(
    (receipt: Receipt, found: "sent" | "checked") => {
      // A check after a changed retry may find the sale as it was first sent.
      const mayDiffer = found === "checked" && slot.current?.edited === true;
      slot.current = null;
      changeCart([]);
      setPaying(false);
      setSale(IDLE_SALE);
      setView({ name: "receipt", receipt, mayDiffer });
    },
    [slot, changeCart]
  );

  /**
   * Asks the server whether the attempt's sale exists. The server, not a status
   * code, decides: 200 means it was recorded, 404 means it was not, and anything
   * else leaves the sale locked until a check answers.
   */
  const reconcile = useCallback(async () => {
    const attempt = slot.current;
    if (!attempt || sending.current || checking.current) {
      return;
    }
    checking.current = true;
    setSale((now) => ({ ...now, locked: true, checking: true, problem: null }));
    const outcome = await getSale(session, business.id, attempt.body.id);
    checking.current = false;
    if (slot.current === null) {
      // The sale was forgotten while the check ran: the new sale may go ahead.
      setSale((now) => ({ ...now, checking: false }));
      return;
    }
    if (outcome.kind === "ok") {
      finish(outcome.receipt, "checked");
    } else if (outcome.kind === "http" && outcome.status === 404) {
      setSale({ ...IDLE_SALE, absent: true });
    } else if (outcome.kind === "unreadable") {
      setSale({ ...IDLE_SALE, locked: true, notice: "recorded" });
    } else {
      setSale({ ...IDLE_SALE, locked: true, problem: outcome.problem });
    }
  }, [slot, session, business.id, finish]);

  async function submitSale(tenderedMinor: number, cashText: string) {
    if (sending.current || checking.current) {
      return;
    }
    if (!catalogue) {
      // A stored sale can open before the products have loaded: say why nothing happens.
      setSale((now) => ({ ...now, problem: { kind: "catalogue-missing" } }));
      return;
    }
    sending.current = true;
    const existing = slot.current;
    const firstSend = existing === null;
    // After a check found no record, a retry keeps the id: if the first request
    // were somehow still on its way, the server cannot record two sales under it.
    const unchanged =
      existing !== null &&
      existing.body.tendered_minor === tenderedMinor &&
      JSON.stringify(existing.cart) === JSON.stringify(cart);
    const attempt =
      existing && unchanged
        ? { ...existing, cashText }
        : {
            sent: true,
            body: toSaleBody(
              cart,
              catalogue.vat,
              existing?.body.id ?? crypto.randomUUID(),
              tenderedMinor
            ),
            cart,
            cashText,
            // Changed under an id that was already sent: say so on the receipt.
            ...(existing === null ? {} : { edited: true as const }),
          };
    // Written BEFORE the request leaves: from here the sale may exist.
    slot.current = attempt;
    setSale({ ...IDLE_SALE, locked: true, busy: true });
    const outcome = await recordSale(session, business.id, attempt.body);
    sending.current = false;
    if (outcome.kind === "ok") {
      finish(outcome.receipt, "sent");
      return;
    }
    if (
      firstSend &&
      outcome.kind === "http" &&
      (outcome.status === 400 || outcome.status === 422)
    ) {
      // Validation refused the very first send: nothing could have been recorded.
      slot.current = null;
      setSale({ ...IDLE_SALE, problem: outcome.problem });
      return;
    }
    setSale({ ...IDLE_SALE, locked: true });
    await reconcile();
  }

  /** Forgets the attempt after the server said it has no record of it. */
  function cancelSale() {
    slot.current = null;
    // A check may still be on its way; Complete sale waits for it.
    setSale({ ...IDLE_SALE, checking: checking.current });
    setPaying(false);
  }

  /** The cashier has checked Today: forget the sale and empty the basket. */
  function confirmRecorded() {
    cancelSale();
    changeCart([]);
  }

  // On opening (or after a reload) a stored sale is checked at once, and again
  // whenever the phone comes back online.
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

  const pending = sale.locked || sale.notice !== null;
  // The phone's Back: from the cash step to the basket, and from Today or a receipt
  // to Sell. A sale that may exist keeps its screen, as its own button does.
  useBackStep(paying, () => {
    if (!pending) {
      setPaying(false);
    }
  });
  useBackStep(view.name !== "sell", () => setView({ name: "sell" }));
  useEffect(() => {
    onPending?.(pending);
    return () => onPending?.(false);
  }, [pending, onPending]);

  const load = useCallback(async () => {
    setProblem(null);
    const outcome = await loadCatalogue(session, business.id);
    if (!outcome.ok) {
      setProblem(outcome.problem);
      return;
    }
    if (checkBasket(outcome.value)) {
      setPaying(false); // The total has changed: back to the basket, which says why.
    }
    setCatalogue(outcome.value);
  }, [session, business.id, checkBasket]);

  useEffect(() => {
    void load();
  }, [load]);
  useBackOnline(load);

  /** Tapping a product under a receipt starts the next sale. */
  function changeBasket(next: Cart) {
    changeCart(next);
    if (view.name === "receipt") {
      setView({ name: "sell" });
    }
  }

  const picking = view.name === "sell" && !paying;
  const products = (
    <>
      {problem ? (
        <CatalogueProblem
          kept={basket.waiting}
          nothing={catalogue === null}
          onRetry={load}
          problem={problem}
        />
      ) : null}
      {picking && basket.cameBack ? (
        <DraftNotice onClear={() => changeCart([])}>
          {basket.cameBack}
        </DraftNotice>
      ) : null}
      {!problem && catalogue === null ? (
        <p className="text-pwa-muted text-base" role="status">
          Loading products…
        </p>
      ) : null}
      {catalogue ? (
        <Products
          businessId={business.id}
          cart={cart}
          catalogue={catalogue}
          onCart={changeBasket}
          session={session}
        />
      ) : null}
    </>
  );
  let step: ReactNode = null;
  if (view.name === "receipt") {
    step = (
      <SaleDone
        businessName={business.name}
        onNext={() => setView({ name: "sell" })}
        view={view}
      />
    );
  } else if (paying) {
    step = (
      <PayPanel
        cart={cart}
        initialCash={slot.current?.cashText ?? ""}
        onBack={() => setPaying(false)}
        onCancelSale={cancelSale}
        onCheckAgain={() => void reconcile()}
        onConfirmRecorded={confirmRecorded}
        onOpenToday={() => setView({ name: "today" })}
        onSubmit={(tendered, cashText) => void submitSale(tendered, cashText)}
        sale={sale}
      />
    );
  }
  const basketProps = {
    cart,
    onCart: changeCart,
    onCharge: () => setPaying(true),
  };

  return (
    <>
      {top({
        current: view.name === "today" ? "today" : "sell",
        items: TABS,
        onTab: (id) =>
          setView(id === "today" ? { name: "today" } : { name: "sell" }),
      })}

      {catalogue ? (
        <div className="contents md:block md:px-6 md:pt-3 md:empty:hidden">
          <OfflineNotice>
            Prices may be out of date, and a sale waits until the signal is
            back. Your basket stays here.
          </OfflineNotice>
        </div>
      ) : null}

      {view.name === "today" ? (
        <div className="contents md:block md:min-h-0 md:flex-1 md:overflow-y-auto md:p-6 lg:p-8">
          <TodayScreen
            businessId={business.id}
            businessName={business.name}
            session={session}
          />
        </div>
      ) : (
        <SellLayout
          basket={basketProps}
          products={products}
          step={step}
          // The basket must not change under the cash step.
          still={paying}
        />
      )}
    </>
  );
}

const TABS = [
  { icon: "basket", id: "sell", label: "Sell" },
  { icon: "receipt", id: "today", label: "Today" },
] as const;

/**
 * Selling. On a phone one thing at a time: the products, or the step after them.
 * With room for two columns the products stay, and the basket, the cash step and
 * the receipt take turns on the right.
 */
function SellLayout({
  basket,
  products,
  step,
  still,
}: {
  readonly basket: {
    readonly cart: Cart;
    readonly onCart: (next: Cart) => void;
    readonly onCharge: () => void;
  };
  readonly products: ReactNode;
  /** The cash step or the receipt; null while the cashier picks products. */
  readonly step: ReactNode;
  readonly still: boolean;
}) {
  const wide = useWide();
  if (!wide) {
    return (
      step ?? (
        <>
          <div className="flex flex-col gap-4 pb-20">{products}</div>
          <BasketBar {...basket} />
        </>
      )
    );
  }
  return (
    <div className="flex min-h-0 flex-1">
      <div
        className={`flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6 lg:px-8 ${still ? "opacity-50" : ""}`}
        inert={still}
      >
        {products}
      </div>
      <aside
        aria-label="This sale"
        className="border-pwa-rule w-[23rem] shrink-0 overflow-y-auto border-l p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] xl:w-[26rem] xl:p-6"
      >
        {step ?? <BasketPane {...basket} />}
      </aside>
    </div>
  );
}

/** The receipt of the sale that was just recorded. */
function SaleDone({
  businessName,
  onNext,
  view,
}: {
  readonly businessName: string;
  readonly onNext: () => void;
  readonly view: Extract<View, { name: "receipt" }>;
}) {
  useStartAtTop();
  return (
    <div className="flex flex-col gap-4">
      <p className="font-semibold" role="status">
        Sale recorded.
      </p>
      {view.mayDiffer ? (
        <p className={NOTICE} role="status">
          {RECEIPT_MAY_DIFFER}
        </p>
      ) : null}
      <ReceiptView businessName={businessName} receipt={view.receipt} />
      <button className={BUTTON} onClick={onNext} type="button">
        New sale
      </button>
      {/* Under the receipt and New sale, never beside Complete sale. */}
      <InstallAfterSale />
    </div>
  );
}

/** The products did not load: the whole screen when there are none to sell from. */
function CatalogueProblem({
  kept,
  nothing,
  onRetry,
  problem,
}: {
  readonly kept: boolean;
  readonly nothing: boolean;
  readonly onRetry: () => unknown;
  readonly problem: Problem;
}) {
  if (nothing && problem.kind === "no-signal") {
    return <NoConnection app="Shop Keeper" kept={kept} onRetry={onRetry} />;
  }
  return (
    <div className="flex flex-col gap-3">
      <p className={ALERT} role="alert">
        {problemMessage(problem)}
      </p>
      <button className={BUTTON} onClick={() => void onRetry()} type="button">
        Try again
      </button>
    </div>
  );
}
