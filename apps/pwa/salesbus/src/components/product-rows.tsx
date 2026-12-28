"use client";

import { Icon } from "@barrelsgd/pwa-kit/components/icons";
import { useState } from "react";
import { FIELD } from "@/components/notice";
import { parseMoney } from "@/lib/money";
import type { ProductChoice } from "@/lib/van-api";
import type { LineEntry } from "@/lib/visit";

/** Every product with its price and a stepper: what this stop bought. */
export function ProductRows({
  lines,
  onPrice,
  onQuantity,
  products,
}: {
  readonly lines: readonly LineEntry[];
  readonly onPrice: (productId: string, priceText: string) => void;
  readonly onQuantity: (productId: string, next: number) => void;
  readonly products: readonly ProductChoice[];
}) {
  if (products.length === 0) {
    return (
      <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
        No products to sell yet. You can still record the cash taken.
      </p>
    );
  }
  return (
    <ul className="grid gap-x-6 xl:@xl:grid-cols-2">
      {lines.map((line, index) => (
        <ProductRow
          key={line.productId}
          line={line}
          name={products[index]?.name ?? ""}
          onPrice={(next) => onPrice(line.productId, next)}
          onQuantity={(next) => onQuantity(line.productId, next)}
        />
      ))}
    </ul>
  );
}

const STEP =
  "grid size-14 shrink-0 place-items-center rounded-xl [@media(max-height:480px)]:size-11";

function ProductRow({
  line,
  name,
  onPrice,
  onQuantity,
}: {
  readonly line: LineEntry;
  readonly name: string;
  readonly onPrice: (next: string) => void;
  readonly onQuantity: (next: number) => void;
}) {
  return (
    <li className="border-pwa-rule flex items-center gap-3 border-b py-1.5">
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="text-lg leading-snug font-semibold break-words">{name}</p>
        <Price name={name} onPrice={onPrice} text={line.priceText} />
      </div>
      <div className="flex shrink-0 items-center">
        <button
          aria-label={`One less ${name}`}
          className={`${STEP} border-pwa-rule border-2`}
          onClick={() => onQuantity(line.quantity - 1)}
          type="button"
        >
          <Icon name="minus" />
        </button>
        <span
          aria-live="polite"
          className={`min-w-12 px-1 text-center text-xl tabular-nums ${
            line.quantity === 0 ? "text-pwa-muted font-semibold" : "font-bold"
          }`}
        >
          {line.quantity}
        </span>
        <button
          aria-label={`One more ${name}`}
          className={`${STEP} bg-pwa-accent text-pwa-on-accent`}
          onClick={() => onQuantity(line.quantity + 1)}
          type="button"
        >
          <Icon name="plus" />
        </button>
      </div>
    </li>
  );
}

/**
 * The price in force. It seldom changes, so it is text until it is tapped. A price
 * that is missing or not an amount keeps its box open.
 */
function Price({
  name,
  onPrice,
  text,
}: {
  readonly name: string;
  readonly onPrice: (next: string) => void;
  readonly text: string;
}) {
  const [editing, setEditing] = useState(false);
  const [asked, setAsked] = useState(false);
  if (editing || parseMoney(text) === null) {
    return (
      <label className="flex max-w-36 flex-col gap-1 pt-1 text-sm">
        Price (XCD)
        <input
          aria-label={`Price of ${name} (XCD)`}
          // Opened by a tap on the price: the keypad is what the driver wants next.
          autoFocus={asked}
          className={FIELD}
          inputMode="decimal"
          onBlur={() => setEditing(false)}
          onChange={(event) => onPrice(event.target.value)}
          onFocus={() => setEditing(true)}
          value={text}
        />
      </label>
    );
  }
  return (
    <button
      aria-label={`${text} each, change the price of ${name}`}
      className="text-pwa-muted flex min-h-11 max-w-full min-w-11 items-start gap-1.5 self-start text-left text-base leading-snug tabular-nums"
      onClick={() => {
        setAsked(true);
        setEditing(true);
      }}
      type="button"
    >
      <span className="min-w-0 break-words">{text} each</span>
      <Icon className="mt-0.5 size-4 shrink-0" name="edit" />
    </button>
  );
}
