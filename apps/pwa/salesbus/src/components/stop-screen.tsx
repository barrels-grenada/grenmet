"use client";

import type {
  SalesbusVisitCreate,
  SalesbusVisitPublic as Visit,
} from "@barrelsgd/api-client";
import { DraftNotice } from "@barrelsgd/pwa-kit/components/draft-notice";
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import type { DraftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { useKeepDraft } from "@barrelsgd/pwa-kit/lib/draft";
import { useRef, useState } from "react";
import { FIELD, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/notice";
import type { StopDraft } from "@/lib/drafts";
import { formatMoney, moneyText, parseMoney } from "@/lib/money";
import type { Outcome } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { ProductChoice } from "@/lib/van-api";
import type { Built, LineEntry } from "@/lib/visit";
import { buildSkipped, buildVisited } from "@/lib/visit";

interface StopScreenProps {
  /** What was typed for this stop and not saved yet. */
  readonly draft: DraftSlot<StopDraft>;
  readonly label: string;
  readonly onCancel: () => void;
  readonly onSaved: (visit: Visit) => void;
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
  draft,
  label,
  onCancel,
  onRestart,
  onSaved,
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
  const empty =
    changed.length === 0 &&
    `${cashText}${note}${reason}` === "" &&
    lastSent.current === null;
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
  useKeepDraft(draft, empty ? null : typed());

  useBackStep(true, onCancel);
  useBackStep(skipping, () => setSkipping(false));

  const total = lines.reduce((sum, line) => {
    const price = parseMoney(line.priceText);
    return price === null ? sum : sum + price * line.quantity;
  }, 0);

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

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <button
          className="text-pwa-accent min-h-11 self-start font-semibold"
          onClick={onCancel}
          type="button"
        >
          Back to stops
        </button>
        <h2 className="text-2xl font-semibold tracking-tight break-words">
          {label}
        </h2>
      </div>
      {kept ? <DraftNotice onClear={onRestart} /> : null}

      {skipping ? (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-2 text-lg font-semibold">
            Why is this stop skipped?
            <input
              className={FIELD}
              onChange={(event) => setReason(event.target.value)}
              value={reason}
            />
          </label>
          <button
            className={PRIMARY_BUTTON}
            disabled={saving}
            onClick={() =>
              void submit((id) => buildSkipped(common(id), reason))
            }
            type="button"
          >
            {saving ? "Saving…" : "Confirm skip"}
          </button>
          <button
            className={SECONDARY_BUTTON}
            onClick={() => setSkipping(false)}
            type="button"
          >
            Back
          </button>
        </div>
      ) : (
        <>
          {products.length === 0 ? (
            <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
              No products to sell yet. You can still record the cash taken.
            </p>
          ) : (
            <ul className="divide-pwa-rule flex flex-col divide-y">
              {lines.map((line, index) => (
                <li className="flex flex-col gap-3 py-4" key={line.productId}>
                  <p className="text-lg font-semibold break-words">
                    {products[index]?.name}
                  </p>
                  <div className="flex items-center gap-3">
                    <button
                      aria-label={`One less ${products[index]?.name ?? ""}`}
                      className={`${SECONDARY_BUTTON} w-14 px-0 text-2xl`}
                      onClick={() =>
                        setQuantity(line.productId, line.quantity - 1)
                      }
                      type="button"
                    >
                      −
                    </button>
                    <span
                      aria-live="polite"
                      className="min-w-10 text-center text-2xl font-semibold"
                    >
                      {line.quantity}
                    </span>
                    <button
                      aria-label={`One more ${products[index]?.name ?? ""}`}
                      className={`${PRIMARY_BUTTON} w-14 px-0 text-2xl`}
                      onClick={() =>
                        setQuantity(line.productId, line.quantity + 1)
                      }
                      type="button"
                    >
                      +
                    </button>
                    <label className="flex min-w-0 flex-1 flex-col text-sm">
                      Price (XCD)
                      <input
                        className={FIELD}
                        inputMode="decimal"
                        onChange={(event) =>
                          setPrice(line.productId, event.target.value)
                        }
                        value={line.priceText}
                      />
                    </label>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <p className="text-2xl font-semibold">Sales {formatMoney(total)}</p>

          <label className="flex flex-col gap-2 text-lg font-semibold">
            Cash collected (XCD)
            <input
              className={FIELD}
              inputMode="decimal"
              onChange={(event) => setCashText(event.target.value)}
              placeholder="0.00"
              value={cashText}
            />
          </label>
          <label className="flex flex-col gap-2 text-lg font-semibold">
            Note (optional)
            <input
              className={FIELD}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
              value={note}
            />
          </label>
        </>
      )}

      {message ? (
        <p
          className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg"
          role="alert"
        >
          {message}
        </p>
      ) : null}

      {skipping ? null : (
        <div className="flex flex-col gap-3">
          <button
            className={PRIMARY_BUTTON}
            disabled={saving}
            onClick={() =>
              void submit((id) =>
                buildVisited(common(id), { lines, cashText, note })
              )
            }
            type="button"
          >
            {saving ? "Saving…" : "Save stop"}
          </button>
          <button
            className={SECONDARY_BUTTON}
            disabled={saving}
            onClick={() => setSkipping(true)}
            type="button"
          >
            Skip stop
          </button>
        </div>
      )}
    </section>
  );
}
