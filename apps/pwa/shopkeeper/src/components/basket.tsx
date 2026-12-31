"use client";

import { Icon } from "@barrelsgd/pwa-kit/components/icons";
import { Sheet } from "@barrelsgd/pwa-kit/components/sheet";
import { useState } from "react";
import { lineLabel } from "@/components/products";
import { ALERT, BUTTON, NOTICE } from "@/components/ui";
import type { Cart, CartLine } from "@/lib/cart";
import {
  cartTotal,
  itemCount,
  lineTotal,
  MAX_QUANTITY,
  overCeiling,
  setQuantity,
} from "@/lib/cart";
import { formatMoney } from "@/lib/money";

interface BasketProps {
  readonly cart: Cart;
  readonly onCart: (next: Cart) => void;
  /** Takes the cashier to the cash step. */
  readonly onCharge: () => void;
}

const STEP =
  "border-pwa-rule grid size-12 place-items-center rounded-xl border-[1.5px] disabled:opacity-60";

/** The basket beside the products, on a tablet or a computer. */
export function BasketPane({ cart, onCart, onCharge }: BasketProps) {
  return (
    <section
      aria-labelledby="basket-title"
      className="flex min-h-full flex-col gap-1"
    >
      <h3 className="text-[1.375rem] font-bold" id="basket-title">
        Basket
      </h3>
      <Lines cart={cart} onCart={onCart} />
      <div className="bg-pwa-background sticky bottom-0 mt-auto flex flex-col gap-3 pt-3">
        <Total cart={cart} />
        <ChargeButton cart={cart} onCharge={onCharge} />
      </div>
    </section>
  );
}

/** On a phone: the total and Charge under the thumb, and the basket in a sheet. */
export function BasketBar({ cart, onCart, onCharge }: BasketProps) {
  const [open, setOpen] = useState(false);
  const count = itemCount(cart);
  return (
    <div className="bg-pwa-background border-pwa-rule fixed inset-x-0 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-10 flex items-center gap-2.5 border-t px-4 py-3">
      <button
        aria-label={`Open the basket, ${count} ${count === 1 ? "item" : "items"}`}
        className="border-pwa-rule flex min-h-14 min-w-16 items-center justify-center gap-2 rounded-xl border-[1.5px] px-3 text-lg font-bold tabular-nums"
        onClick={() => setOpen(true)}
        type="button"
      >
        <Icon name="basket" />
        {count}
      </button>
      <div className="min-w-0 flex-1">
        <ChargeButton amount cart={cart} onCharge={onCharge} />
      </div>
      <Sheet
        closeButton
        onClose={() => setOpen(false)}
        open={open}
        title="Basket"
      >
        <Lines cart={cart} onCart={onCart} />
        <Total cart={cart} />
        <ChargeButton
          cart={cart}
          onCharge={() => {
            setOpen(false);
            onCharge();
          }}
        />
      </Sheet>
    </div>
  );
}

function Total({ cart }: { readonly cart: Cart }) {
  return (
    <p className="flex flex-wrap items-baseline justify-between gap-x-3 font-bold">
      Total
      <span className="text-3xl tracking-tight tabular-nums">
        {formatMoney(cartTotal(cart))}
      </span>
    </p>
  );
}

function ChargeButton({
  amount = false,
  cart,
  onCharge,
}: {
  /** Says the total too, where no total stands above it. */
  readonly amount?: boolean;
  readonly cart: Cart;
  readonly onCharge: () => void;
}) {
  if (overCeiling(cart)) {
    return (
      <p className={ALERT} role="alert">
        That total is too large for one sale. Remove something.
      </p>
    );
  }
  return (
    <button
      className={`${BUTTON} min-h-14 w-full text-lg font-bold tabular-nums`}
      disabled={cart.length === 0}
      onClick={onCharge}
      type="button"
    >
      {amount && cart.length > 0
        ? `Charge ${formatMoney(cartTotal(cart))}`
        : "Charge"}
    </button>
  );
}

function Lines({
  cart,
  onCart,
}: {
  readonly cart: Cart;
  readonly onCart: (next: Cart) => void;
}) {
  if (cart.length === 0) {
    return (
      <p className={NOTICE} role="status">
        Nothing in the basket yet. Tap a product to add it.
      </p>
    );
  }
  return (
    <>
      <ul className="divide-pwa-rule flex flex-col divide-y">
        {cart.map((line) => (
          <Line
            key={line.key}
            line={line}
            onQuantity={(next) => onCart(setQuantity(cart, line.key, next))}
          />
        ))}
      </ul>
      <button
        className="text-pwa-accent min-h-11 self-start font-semibold"
        onClick={() => onCart([])}
        type="button"
      >
        Clear basket
      </button>
    </>
  );
}

function Line({
  line,
  onQuantity,
}: {
  readonly line: CartLine;
  readonly onQuantity: (next: number) => void;
}) {
  const label = lineLabel(line);
  const last = line.quantity === 1;
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold break-words">{label}</span>
        <span className="text-pwa-muted tabular-nums">
          {formatMoney(lineTotal(line))}
        </span>
      </span>
      <span className="flex shrink-0 items-center">
        <button
          aria-label={last ? `Remove ${label}` : `One fewer ${label}`}
          className={STEP}
          onClick={() => onQuantity(line.quantity - 1)}
          type="button"
        >
          <Icon className="size-5" name={last ? "close" : "minus"} />
        </button>
        <span
          aria-live="polite"
          className="min-w-10 text-center text-xl font-bold tabular-nums"
        >
          {line.quantity}
        </span>
        <button
          aria-label={`One more ${label}`}
          className={STEP}
          disabled={line.quantity >= MAX_QUANTITY}
          onClick={() => onQuantity(line.quantity + 1)}
          type="button"
        >
          <Icon className="size-5" name="plus" />
        </button>
      </span>
    </li>
  );
}
