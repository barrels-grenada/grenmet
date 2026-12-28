"use client";

import type {
  SalesbusVisitCreate,
  SalesbusVisitPublic as Visit,
} from "@barrelsgd/api-client";
import { DraftNotice } from "@barrelsgd/pwa-kit/components/draft-notice";
import { OfflineNotice } from "@barrelsgd/pwa-kit/components/no-connection";
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import type { DraftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { useKeepDraft } from "@barrelsgd/pwa-kit/lib/draft";
import { useStartAtTop } from "@barrelsgd/pwa-kit/lib/use-start-at-top";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import { FIELD, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/notice";
import { ProductRows } from "@/components/product-rows";
import { StopHeader } from "@/components/stop-header";
import type { StopDraft } from "@/lib/drafts";
import { formatMoney, moneyText, parseMoney } from "@/lib/money";
import type { Outcome } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { ProductChoice } from "@/lib/van-api";
import type { Built, LineEntry } from "@/lib/visit";
import { buildSkipped, buildVisited } from "@/lib/visit";

interface StopScreenProps {
  /** It stands beside the route, so there is nothing to go back from. */
  readonly beside: boolean;
  /** What was typed for this stop and not saved yet. */
  readonly draft: DraftSlot<StopDraft>;
  readonly label: string;
  readonly onCancel: () => void;
  readonly onSaved: (visit: Visit) => void;
  /** "Stop 2 of 4" */
  readonly place: string;
  readonly products: ProductChoice[];
  readonly save: (visit: SalesbusVisitCreate) => Promise<Outcome<Visit>>;
  readonly stopId: string;
}

/**
 * One stop. What the driver types is kept on the phone until it is saved, so going
 * back or a restart loses nothing. "Start again" empties it.
 */
export function StopScreen(props: StopScreenProps) {
  const [round, setRound] = useState(0);
  return (
    <StopForm
      {...props}
      key={round}
      onRestart={() => {
        props.draft.clear();
        setRound(round + 1);
      }}
    />
  );
}

/** The lines as kept, on today's products. A price left alone is today's price. */
function linesOf(
  products: readonly ProductChoice[],
  kept: StopDraft | null
): LineEntry[] {
  return products.map((product) => {
    const line = kept?.lines.find((one) => one.productId === product.id);
    return {
      productId: product.id,
      quantity: line?.quantity ?? 0,
      priceText: line?.priceText ?? moneyText(product.currentPriceMinor),
    };
  });
}

/** Whether nothing was typed or sent yet, so there is nothing to keep. */
function isEmpty({ cashText, lastSent, lines, note, reason }: StopDraft) {
  return (
    lines.length === 0 &&
    `${cashText}${note}${reason}` === "" &&
    lastSent === null
  );
}

/** What the lines come to. A price that is not an amount counts for nothing yet. */
function soldTotal(lines: readonly LineEntry[]): number {
  return lines.reduce((sum, line) => {
    const price = parseMoney(line.priceText);
    return price === null ? sum : sum + price * line.quantity;
  }, 0);
}

/** The lines the driver changed. */
function changedLines(
  products: readonly ProductChoice[],
  lines: readonly LineEntry[]
): StopDraft["lines"] {
  return lines.flatMap(({ priceText, productId, quantity }) => {
    const product = products.find((one) => one.id === productId);
    const own =
      product && priceText !== moneyText(product.currentPriceMinor)
        ? priceText
        : null;
    return quantity === 0 && own === null
      ? []
      : [{ priceText: own, productId, quantity }];
  });
}

/** What the driver can enter on a stop. A double tap on Save sends one request. */
function StopForm({
  beside,
  draft,
  label,
  onCancel,
  onRestart,
  onSaved,
  place,
  products,
  save,
  stopId,
}: StopScreenProps & { readonly onRestart: () => void }) {
  const [kept] = useState(() => draft.read());
  const [lines, setLines] = useState<LineEntry[]>(() =>
    linesOf(products, kept)
  );
  const [cashText, setCashText] = useState(kept?.cashText ?? "");
  const [note, setNote] = useState(kept?.note ?? "");
  const [skipping, setSkipping] = useState(kept?.skipping ?? false);
  const [reason, setReason] = useState(kept?.reason ?? "");
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // One visit id per stop opening. It is kept for a retry of the same entry, so a
  // second send of the same body returns the stored visit. A changed entry gets a
  // new id: if the first send actually landed, the stop is already recorded and
  // the server says so (409) instead of recording it twice.
  const arrivedAt = useRef(kept?.arrivedAt ?? new Date().toISOString());
  const visitId = useRef(kept?.visitId ?? crypto.randomUUID());
  const lastSent = useRef<string | null>(kept?.lastSent ?? null);
  const inFlight = useRef(false);

  const changed = changedLines(products, lines);
  const typed = (): StopDraft => ({
    arrivedAt: arrivedAt.current,
    cashText,
    lastSent: lastSent.current,
    lines: changed,
    note,
    reason,
    skipping,
    visitId: visitId.current,
  });
  useKeepDraft(draft, isEmpty(typed()) ? null : typed());

  useBackStep(!beside, onCancel);
  useBackStep(skipping, () => setSkipping(false));

  useStartAtTop();

  const total = soldTotal(lines);

  function setQuantity(productId: string, next: number) {
    setLines((current) =>
      current.map((line) =>
        line.productId === productId
          ? { ...line, quantity: Math.max(0, next) }
          : line
      )
    );
  }

  function setPrice(productId: string, priceText: string) {
    setLines((current) =>
      current.map((line) =>
        line.productId === productId ? { ...line, priceText } : line
      )
    );
  }

  async function submit(build: (id: string) => Built) {
    if (inFlight.current) {
      return;
    }
    const probe = build(visitId.current);
    if (!probe.ok) {
      setMessage(probe.message);
      return;
    }
    const key = JSON.stringify({ ...probe.visit, id: "" });
    if (lastSent.current !== null && lastSent.current !== key) {
      visitId.current = crypto.randomUUID();
    }
    const built = build(visitId.current);
    if (!built.ok) {
      return;
    }
    lastSent.current = key;
    // Before the request leaves: a retry after a restart must send the same visit.
    draft.write(typed());
    inFlight.current = true;
    setSaving(true);
    setMessage(null);
    const outcome = await save(built.visit);
    inFlight.current = false;
    setSaving(false);
    if (outcome.ok) {
      draft.clear();
      onSaved(outcome.value);
      return;
    }
    setMessage(problemMessage(outcome.problem));
  }

  const common = (id: string) => ({ id, stopId, arrivedAt: arrivedAt.current });

  const noteField = (
    <label className="flex min-w-0 flex-col gap-1 text-base font-semibold">
      Note, if needed
      <input
        className={FIELD}
        maxLength={500}
        onChange={(event) => setNote(event.target.value)}
        value={note}
      />
    </label>
  );

  return (
    <section className="flex flex-1 flex-col md:min-h-0">
      <StopHeader
        label={label}
        onBack={beside ? null : onCancel}
        onSkip={skipping || saving ? null : () => setSkipping(true)}
        place={place}
      >
        {beside ? null : <OfflineNotice />}
      </StopHeader>
      <div className="@container flex flex-1 flex-col gap-4 py-4 md:min-h-0 md:overflow-y-auto md:px-8">
        {kept ? <DraftNotice onClear={onRestart} /> : null}
        {skipping ? (
          <SkipForm
            message={message}
            onBack={() => setSkipping(false)}
            onConfirm={() =>
              void submit((id) => buildSkipped(common(id), reason))
            }
            onReason={setReason}
            reason={reason}
            saving={saving}
          />
        ) : (
          <>
            <ProductRows
              lines={lines}
              onPrice={setPrice}
              onQuantity={setQuantity}
              products={products}
            />
            {beside ? null : noteField}
          </>
        )}
      </div>
      {skipping ? null : (
        <StopFoot
          cashText={cashText}
          message={message}
          noteField={beside ? noteField : null}
          onCash={setCashText}
          onSave={() =>
            void submit((id) =>
              buildVisited(common(id), { lines, cashText, note })
            )
          }
          saving={saving}
          total={total}
        />
      )}
    </section>
  );
}

/** What stays under the thumb: the sum, the cash and Save. */
function StopFoot({
  cashText,
  message,
  noteField,
  onCash,
  onSave,
  saving,
  total,
}: {
  readonly cashText: string;
  readonly message: string | null;
  /** With room the note stands beside the cash; on a phone it is with the products. */
  readonly noteField: ReactNode;
  readonly onCash: (next: string) => void;
  readonly onSave: () => void;
  readonly saving: boolean;
  readonly total: number;
}) {
  return (
    <div className="bg-pwa-background border-pwa-rule sticky bottom-0 z-10 -mx-5 flex flex-col gap-3 border-t px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:static md:mx-0 md:px-8 md:pt-4 md:pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      {message ? <Refusal>{message}</Refusal> : null}
      <div className="grid grid-cols-2 items-end gap-4">
        {noteField ? null : <SoldHere total={total} />}
        <label className="flex min-w-0 flex-col gap-1 text-base font-semibold">
          Cash taken (XCD)
          <input
            className={`${FIELD} font-bold tabular-nums`}
            inputMode="decimal"
            onChange={(event) => onCash(event.target.value)}
            placeholder="0.00"
            value={cashText}
          />
        </label>
        {noteField}
      </div>
      {noteField ? <SoldHere total={total} /> : null}
      <button
        className={PRIMARY_BUTTON}
        disabled={saving}
        onClick={onSave}
        type="button"
      >
        {saving ? "Saving…" : "Save stop"}
      </button>
    </div>
  );
}

function Refusal({ children }: { readonly children: string }) {
  return (
    <p
      className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg"
      role="alert"
    >
      {children}
    </p>
  );
}

function SoldHere({ total }: { readonly total: number }) {
  return (
    <p className="flex min-w-0 flex-col text-base font-semibold md:flex-row md:items-baseline md:justify-between">
      Sold here
      <span className="flex min-h-14 items-center text-2xl font-bold tracking-tight tabular-nums md:min-h-0">
        {formatMoney(total)}
      </span>
    </p>
  );
}

function SkipForm({
  message,
  onBack,
  onConfirm,
  onReason,
  reason,
  saving,
}: {
  readonly message: string | null;
  readonly onBack: () => void;
  readonly onConfirm: () => void;
  readonly onReason: (next: string) => void;
  readonly reason: string;
  readonly saving: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 md:max-w-xl">
      <label className="flex flex-col gap-2 text-lg font-semibold">
        Why is this stop skipped?
        <input
          className={FIELD}
          onChange={(event) => onReason(event.target.value)}
          value={reason}
        />
      </label>
      {message ? <Refusal>{message}</Refusal> : null}
      <button
        className={PRIMARY_BUTTON}
        disabled={saving}
        onClick={onConfirm}
        type="button"
      >
        {saving ? "Saving…" : "Confirm skip"}
      </button>
      <button className={SECONDARY_BUTTON} onClick={onBack} type="button">
        Back
      </button>
    </div>
  );
}
