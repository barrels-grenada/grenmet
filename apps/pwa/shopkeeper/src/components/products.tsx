"use client";

import { Icon } from "@barrelsgd/pwa-kit/components/icons";
import { Sheet } from "@barrelsgd/pwa-kit/components/sheet";
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import type { FormEvent, Ref, RefObject } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { ALERT, BUTTON, BUTTON_QUIET, FIELD, NOTICE } from "@/components/ui";
import type { Cart, CartLine } from "@/lib/cart";
import { addLine, MAX_SALE_LINES } from "@/lib/cart";
import { formatMoney, formatPrice, parseAmountMinor } from "@/lib/money";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { Catalogue, TillProduct, TillUnit } from "@/lib/sales-api";
import { loadUnits } from "@/lib/sales-api";
import type { ShopSession } from "@/lib/session";

/** The most tiles of a search, or of a shop without favourites. */
const TILES = 20;

const TILE =
  "bg-pwa-background flex h-full min-h-23 w-full flex-col justify-between gap-2 rounded-xl p-3 text-left leading-tight font-semibold md:min-h-27 md:p-3.5";

function findProduct(catalogue: Catalogue, id: string) {
  return (
    catalogue.products.find((product) => product.id === id) ??
    catalogue.favourites.find((product) => product.id === id)
  );
}

interface ProductsProps {
  readonly businessId: string;
  readonly cart: Cart;
  readonly catalogue: Catalogue;
  readonly onCart: (next: Cart) => void;
  readonly session: ShopSession;
}

/** A basket line's name; a catalogue line also names its unit. */
export function lineLabel(line: CartLine): string {
  return line.kind === "unit"
    ? `${line.name} (${line.unitName})`
    : line.description;
}

/** The tiles: what matches the search, else the favourites, else all products. */
function tilesFor(catalogue: Catalogue, query: string) {
  const search = query.trim().toLowerCase();
  if (search === "" && catalogue.favourites.length > 0) {
    const { favourites } = catalogue;
    return { matches: favourites, shown: favourites, title: "Favourites" };
  }
  const matches = catalogue.products.filter((product) =>
    product.name.toLowerCase().includes(search)
  );
  return {
    matches,
    shown: matches.slice(0, TILES),
    title: search === "" ? "Products" : "Matching products",
  };
}

/** How many of a product the basket holds, in any unit. */
function inBasket(cart: Cart, productId: string): number {
  return cart.reduce(
    (sum, line) =>
      line.kind === "unit" && line.productId === productId
        ? sum + line.quantity
        : sum,
    0
  );
}

/** The products to tap. One tap adds one; a product with more units asks which. */
export function Products({
  businessId,
  cart,
  catalogue,
  onCart,
  session,
}: ProductsProps) {
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const otherField = useRef<HTMLInputElement>(null);
  const units = useRef(new Map<string, TillUnit[]>());
  const catalogueRef = useRef(catalogue);
  useLayoutEffect(() => {
    catalogueRef.current = catalogue;
  }, [catalogue]);
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const returnFocusTo = useRef<string | null>(null);
  const [picking, setPicking] = useState<{
    readonly productId: string;
    readonly units: TillUnit[];
  } | null>(null);

  /** Closes the picker and puts focus back on the product that was tapped. */
  function closePicker(productId: string) {
    returnFocusTo.current = productId;
    setPicking(null);
  }
  useBackStep(picking !== null, () => {
    if (picking) {
      closePicker(picking.productId);
    }
  });
  // Focus goes back after the picker has left the page, in the same commit, never on a timer.
  useLayoutEffect(() => {
    const productId = returnFocusTo.current;
    if (productId !== null) {
      returnFocusTo.current = null;
      tiles.current.get(productId)?.focus();
    }
  });

  async function addProduct(product: TillProduct) {
    setProblem(null);
    setNotice(null);
    if (product.priceMinor === null) {
      setNotice(
        `${product.name} has no price yet. Add it as another amount, or ask the owner to set a price.`
      );
      return;
    }
    let options = units.current.get(product.id);
    if (!options) {
      setAdding(product.id);
      const outcome = await loadUnits(session, businessId, product.id);
      setAdding(null);
      if (!outcome.ok) {
        setProblem(outcome.problem);
        return;
      }
      options = outcome.value;
      units.current.set(product.id, options);
    }
    const [only, ...others] = options;
    if (only && others.length === 0) {
      addUnit(product.id, only);
      return;
    }
    // More than one unit: the cashier picks, smallest first and preselected.
    setPicking({ productId: product.id, units: options });
  }

  function addUnit(productId: string, unit: TillUnit) {
    const product = findProduct(catalogueRef.current, productId);
    if (!product) {
      setNotice("That product is no longer in the list.");
      return;
    }
    if (product.priceMinor === null) {
      setNotice(`${product.name} has no price now.`);
      return;
    }
    tryAdd(cartRef.current, {
      kind: "unit",
      key: crypto.randomUUID(),
      productId: product.id,
      unitId: unit.id,
      unitName: unit.name,
      name: product.name,
      unitPriceMinor: product.priceMinor * unit.unitsPerUnit,
      zeroRated: product.zeroRated,
      quantity: 1,
    });
  }

  /** Adds a line unless the sale would pass the server's line limit. */
  function tryAdd(base: Cart, line: CartLine) {
    const next = addLine(base, line);
    if (next.length > MAX_SALE_LINES) {
      setNotice(
        `One sale holds at most ${MAX_SALE_LINES} different items. Charge this one first.`
      );
      return;
    }
    onCart(next);
  }

  // The newest basket, so two quick taps on a slow answer both count.
  const cartRef = useRef(cart);
  cartRef.current = cart;

  const { matches, shown, title } = tilesFor(catalogue, query);
  const search = query.trim();
  const picked = picking ? findProduct(catalogue, picking.productId) : null;

  return (
    <section aria-labelledby="pick-title" className="flex flex-col gap-3.5">
      <h2 className="sr-only" id="pick-title">
        Sell
      </h2>
      <label className="bg-pwa-surface text-pwa-muted focus-within:outline-pwa-accent flex min-h-13 items-center gap-2.5 rounded-xl px-3.5 focus-within:outline-2">
        <Icon className="size-5" name="search" />
        <span className="sr-only">Search products</span>
        <input
          autoComplete="off"
          className="text-pwa-text placeholder:text-pwa-muted min-h-13 min-w-0 flex-1 bg-transparent text-base outline-none"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search products"
          type="search"
          value={query}
        />
      </label>
      {notice ? (
        <p className={NOTICE} role="status">
          {notice}
        </p>
      ) : null}
      {problem ? (
        <p className={ALERT} role="alert">
          {problemMessage(problem)}
        </p>
      ) : null}
      {picking && picked?.priceMinor != null ? (
        <UnitPicker
          key={picking.productId}
          onAdd={(unit) => {
            addUnit(picking.productId, unit);
            closePicker(picking.productId);
          }}
          onCancel={() => closePicker(picking.productId)}
          product={picked}
          units={picking.units}
        />
      ) : null}
      {picking && picked?.priceMinor == null ? (
        <div className={NOTICE}>
          <p role="status">That product is no longer available to sell.</p>
          <button
            className={BUTTON_QUIET}
            onClick={() => closePicker(picking.productId)}
            type="button"
          >
            Cancel
          </button>
        </div>
      ) : null}
      <h3 className="sr-only">{title}</h3>
      <ul className="grid grid-cols-2 gap-2.5 lg:grid-cols-3 xl:grid-cols-4">
        <li>
          <button
            className={`${TILE} border-pwa-rule border-[1.5px] border-dashed`}
            onClick={() => setOther(true)}
            type="button"
          >
            <span className="text-pwa-accent flex items-center gap-2">
              <Icon className="size-5" name="plus" />
              Other amount
            </span>
            <span className="text-pwa-muted text-sm font-medium">
              Not in the list
            </span>
          </button>
        </li>
        {shown.map((product) => (
          <li key={product.id}>
            <ProductTile
              busy={adding === product.id}
              count={inBasket(cart, product.id)}
              onAdd={() => void addProduct(product)}
              product={product}
              ref={(element) => {
                if (element) {
                  tiles.current.set(product.id, element);
                } else {
                  tiles.current.delete(product.id);
                }
              }}
            />
          </li>
        ))}
      </ul>
      {shown.length === 0 ? (
        <p className={NOTICE} role="status">
          {search === ""
            ? "No products yet. Use Other amount, or ask the owner to add products."
            : "No product matches that. Add it with Other amount."}
        </p>
      ) : null}
      {matches.length > shown.length ? (
        <p className={NOTICE} role="status">
          Showing {shown.length} of {matches.length} products. Search to find
          the rest.
        </p>
      ) : null}
      {search !== "" && catalogue.truncated ? (
        <p className={NOTICE} role="status">
          Only the first {catalogue.products.length} products are searchable.
          Use a favourite or Other amount for the rest.
        </p>
      ) : null}
      <Sheet
        closeButton
        initialFocus={otherField}
        onClose={() => setOther(false)}
        open={other}
        title="Other amount"
      >
        <OtherAmount
          field={otherField}
          onAdd={(description, amountMinor) => {
            setNotice(null);
            setOther(false);
            tryAdd(cart, {
              kind: "custom",
              key: crypto.randomUUID(),
              description,
              unitPriceMinor: amountMinor,
              quantity: 1,
            });
          }}
        />
      </Sheet>
    </section>
  );
}

function ProductTile({
  busy,
  count,
  onAdd,
  product,
  ref,
}: {
  readonly busy: boolean;
  /** How many are in the basket. */
  readonly count: number;
  readonly onAdd: () => void;
  readonly product: TillProduct;
  readonly ref: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      className={`${TILE} disabled:opacity-60 ${
        count > 0
          ? "border-pwa-accent ring-pwa-accent border-[1.5px] ring-1"
          : "border-pwa-rule border-[1.5px]"
      }`}
      disabled={busy}
      onClick={onAdd}
      ref={ref}
      type="button"
    >
      <span className="break-words">{product.name}</span>
      <span className="flex min-h-7 items-center justify-between gap-2">
        <span className="text-pwa-muted font-medium tabular-nums">
          {formatPrice(product.priceMinor, product.currency)}
        </span>
        {count > 0 ? (
          <span className="bg-pwa-accent text-pwa-on-accent grid h-7 min-w-7 place-items-center rounded-full px-2 text-sm font-bold tabular-nums">
            {count}
            <span className="sr-only"> in the basket</span>
          </span>
        ) : null}
      </span>
    </button>
  );
}

function UnitPicker(props: {
  readonly onAdd: (unit: TillUnit) => void;
  readonly onCancel: () => void;
  readonly product: TillProduct;
  readonly units: TillUnit[];
}) {
  const [chosen, setChosen] = useState(props.units[0]?.id ?? "");
  const unit = props.units.find((option) => option.id === chosen);
  const box = useRef<HTMLFieldSetElement>(null);
  // Opening the picker moves focus to it and brings it into view.
  useLayoutEffect(() => {
    box.current?.focus();
    box.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const price = props.product.priceMinor ?? 0;
  return (
    <fieldset
      className="border-pwa-rule flex flex-col gap-2 rounded-lg border p-3"
      ref={box}
      tabIndex={-1}
    >
      <legend className="px-1 font-semibold">
        Sell {props.product.name} as
      </legend>
      {props.units.map((option) => (
        <label
          className="border-pwa-rule flex min-h-12 items-center justify-between gap-3 rounded-lg border px-3"
          key={option.id}
        >
          <span className="flex items-center gap-3">
            <input
              checked={chosen === option.id}
              name="unit"
              onChange={() => setChosen(option.id)}
              type="radio"
              value={option.id}
            />
            <span>
              {option.name}
              <span className="text-pwa-muted text-sm">
                {" "}
                ({option.unitsPerUnit} per unit)
              </span>
            </span>
          </span>
          <span className="font-semibold">
            {formatMoney(price * option.unitsPerUnit)}
          </span>
        </label>
      ))}
      <button
        className={BUTTON}
        disabled={!unit}
        onClick={() => unit && props.onAdd(unit)}
        type="button"
      >
        Add selected unit
      </button>
      <button className={BUTTON_QUIET} onClick={props.onCancel} type="button">
        Cancel
      </button>
    </fieldset>
  );
}

function OtherAmount(props: {
  /** The price: what a cashier types first. */
  readonly field: RefObject<HTMLInputElement | null>;
  readonly onAdd: (description: string, amountMinor: number) => void;
}) {
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseAmountMinor(amount);
    if (amountMinor === null || amountMinor === 0) {
      setError("Type an amount like 12.50.");
      return;
    }
    setError(null);
    props.onAdd(description.trim() || "Custom amount", amountMinor);
    setDescription("");
    setAmount("");
  }

  return (
    <form
      aria-label="Other amount"
      className="flex flex-col gap-3"
      onSubmit={submit}
    >
      <label className="flex flex-col gap-1">
        <span className="text-pwa-muted text-sm">Price (XCD)</span>
        <input
          className={FIELD}
          inputMode="decimal"
          onChange={(event) => setAmount(event.target.value)}
          ref={props.field}
          value={amount}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-pwa-muted text-sm">What is it? (optional)</span>
        <input
          className={FIELD}
          maxLength={200}
          onChange={(event) => setDescription(event.target.value)}
          value={description}
        />
      </label>
      {error ? (
        <p className="text-pwa-bad text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <button className={BUTTON} type="submit">
        Add to basket
      </button>
    </form>
  );
}
