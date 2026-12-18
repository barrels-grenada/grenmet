"use client";

import type {
  SalesbusVisitCreate,
  SalesbusVisitPublic as Visit,
} from "@barrelsgd/api-client";
import { useRef, useState } from "react";
import { FIELD, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/notice";
import { formatMoney, moneyText, parseMoney } from "@/lib/money";
import type { Outcome } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { ProductChoice } from "@/lib/van-api";
import type { Built, LineEntry } from "@/lib/visit";
import { buildSkipped, buildVisited } from "@/lib/visit";

interface StopScreenProps {
  readonly label: string;
  readonly onCancel: () => void;
  readonly onSaved: (visit: Visit) => void;
  readonly products: ProductChoice[];
  readonly save: (visit: SalesbusVisitCreate) => Promise<Outcome<Visit>>;
  readonly stopId: string;
}

/** What the driver can enter on a stop. A double tap on Save sends one request. */
export function StopScreen({
  label,
  onCancel,
  onSaved,
  products,
  save,
  stopId,
}: StopScreenProps) {
  const [lines, setLines] = useState<LineEntry[]>(() =>
    products.map((product) => ({
      productId: product.id,
      quantity: 0,
      priceText: moneyText(product.currentPriceMinor),
    }))
  );
  const [cashText, setCashText] = useState("");
  const [note, setNote] = useState("");
  const [skipping, setSkipping] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // One visit id per stop opening. It is kept for a retry of the same entry, so a
  // second send of the same body returns the stored visit. A changed entry gets a
  // new id: if the first send actually landed, the stop is already recorded and
  // the server says so (409) instead of recording it twice.
  const arrivedAt = useRef(new Date().toISOString());
  const visitId = useRef(crypto.randomUUID());
  const lastSent = useRef<string | null>(null);
  const inFlight = useRef(false);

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
    inFlight.current = true;
    setSaving(true);
    setMessage(null);
    const outcome = await save(built.visit);
    inFlight.current = false;
    setSaving(false);
    if (outcome.ok) {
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
