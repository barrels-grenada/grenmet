import { useKeepDraft } from "@barrelsgd/pwa-kit/lib/draft";
import { useCallback, useRef, useState } from "react";
import {
  basketDraft,
  basketSlot,
  basketWords,
  openBasket,
} from "@/lib/basket-draft";
import type { Cart } from "@/lib/cart";
import type { AttemptSlot } from "@/lib/sale-attempt";
import type { Catalogue } from "@/lib/sales-api";

/**
 * The till's basket, kept on this phone until it is charged. Whenever the products
 * are read, a basket from before is checked against them, so an old price is never
 * charged. A sent sale is not touched: its slot keeps it until the server answers.
 */
export function useBasket(options: {
  readonly businessId: string;
  readonly catalogue: Catalogue | null;
  readonly slot: AttemptSlot;
  readonly userId: string | null;
}) {
  const { catalogue, slot } = options;
  const [cart, setCart] = useState<Cart>(() => slot.current?.cart ?? []);
  const [kept] = useState(() => basketSlot(options.userId, options.businessId));
  // A basket from before a restart, until the products are there.
  const [waiting, setWaiting] = useState(() =>
    slot.current ? null : kept.read()
  );
  const [cameBack, setCameBack] = useState<string | null>(null);

  const unsent =
    slot.current || !catalogue ? null : basketDraft(cart, catalogue);
  useKeepDraft(kept, waiting ?? unsent);
  const latest = useRef({ basket: unsent, waits: false });
  latest.current = { basket: waiting ?? unsent, waits: waiting !== null };

  /** Checks the basket against products just read. True when a line was taken out. */
  const check = useCallback(
    (next: Catalogue): boolean => {
      const { basket, waits } = latest.current;
      if (basket === null || slot.current) {
        return false;
      }
      const opened = openBasket(basket, next);
      const changed = opened.removed.length > 0;
      if (waits || changed) {
        setWaiting(null);
        setCart(opened.cart);
        setCameBack(basketWords(opened.removed));
      }
      return changed;
    },
    [slot]
  );

  const change = useCallback((next: Cart) => {
    setCart(next);
    if (next.length === 0) {
      setCameBack(null);
    }
  }, []);

  return {
    /** What to say above a basket that came back or lost a line; else null. */
    cameBack,
    cart,
    change,
    check,
    /** A basket waits for the products. */
    waiting: waiting !== null,
  };
}
