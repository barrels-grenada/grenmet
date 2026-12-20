// The till's calls: catalogue reads, selling, the day's sales and voids. Every
// answer must match the generated schema before a screen shows it. Creating a
// sale or a void sends its client id twice (in the body and as Idempotency-Key)
// so a retry after a lost answer returns the stored receipt, never a second one.

import type { SalePublic } from "@barrelsgd/api-client";
import {
  commerceOrgCreateSale,
  commerceOrgGetSale,
  commerceOrgGetSettings,
  commerceOrgGetSettingsResponseSchema,
  commerceOrgListFavourites,
  commerceOrgListFavouritesResponseSchema,
  commerceOrgListProducts,
  commerceOrgListProductsResponseSchema,
  commerceOrgListSales,
  commerceOrgListSalesResponseSchema,
  commerceOrgListUnits,
  commerceOrgListUnitsResponseSchema,
  commerceOrgVoidSale,
  salePublicSchema,
} from "@barrelsgd/api-client";
import type { VatRule } from "@/lib/cart";
import type { Outcome, Problem } from "@/lib/problems";
import {
  failed,
  invalidResponse,
  isHttpError,
  problemOf,
} from "@/lib/problems";
import type { SaleBody } from "@/lib/sale-attempt";
import type { ShopSession } from "@/lib/session";

const REQUEST_TIMEOUT_MS = 15_000;
const PRODUCT_PAGE_SIZE = 200;
export const MAX_PRODUCT_PAGES = 5;
const DAY_PAGE_SIZE = 100;

/** A receipt, exactly as the API sends it. */
export type Receipt = SalePublic;

/** A product the till can show: its price in force now, or none. */
export interface TillProduct {
  readonly currency: string | null;
  readonly id: string;
  readonly name: string;
  readonly priceMinor: number | null;
  readonly zeroRated: boolean;
}

export interface Catalogue {
  readonly favourites: TillProduct[];
  readonly products: TillProduct[];
  /** The server holds more products than were loaded, so search cannot see them all. */
  readonly truncated: boolean;
  readonly vat: VatRule;
}

export interface TillUnit {
  readonly id: string;
  readonly name: string;
  readonly unitsPerUnit: number;
}

export interface DaySales {
  readonly count: number;
  readonly date: string;
  readonly saleCount: number;
  readonly sales: Receipt[];
  readonly totalMinor: number;
  readonly voidCount: number;
}

function organisation(businessId: string) {
  return { "X-Barrels-Organisation": businessId };
}

function signal() {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

interface ProductRow {
  readonly current_price: {
    readonly amount_minor: number;
    readonly currency: string;
  } | null;
  readonly id: string;
  readonly name: string;
  readonly zero_rated: boolean;
}

function toProduct(row: ProductRow): TillProduct {
  return {
    id: row.id,
    name: row.name,
    priceMinor: row.current_price?.amount_minor ?? null,
    currency: row.current_price?.currency ?? null,
    zeroRated: row.zero_rated,
  };
}

/** Favourites, every product (for search) and the VAT rule, in one go. */
export async function loadCatalogue(
  session: ShopSession,
  businessId: string
): Promise<Outcome<Catalogue>> {
  try {
    const headers = organisation(businessId);
    const favouritesData = await session.call(
      async () =>
        (
          await commerceOrgListFavourites({
            query: { page: 1, size: 100 },
            headers,
            signal: signal(),
          })
        ).data
    );
    const favourites =
      commerceOrgListFavouritesResponseSchema.safeParse(favouritesData);
    const products: TillProduct[] = [];
    let serverCount = 0;
    for (let page = 1; page <= MAX_PRODUCT_PAGES; page += 1) {
      const data = await session.call(
        async () =>
          (
            await commerceOrgListProducts({
              query: { page, size: PRODUCT_PAGE_SIZE },
              headers,
              signal: signal(),
            })
          ).data
      );
      const parsed = commerceOrgListProductsResponseSchema.safeParse(data);
      if (!parsed.success) {
        throw invalidResponse();
      }
      products.push(...parsed.data.data.map(toProduct));
      serverCount = parsed.data.count;
      if (
        products.length >= parsed.data.count ||
        parsed.data.data.length === 0
      ) {
        break;
      }
    }
    const settingsData = await session.call(
      async () =>
        (await commerceOrgGetSettings({ headers, signal: signal() })).data
    );
    const settings =
      commerceOrgGetSettingsResponseSchema.safeParse(settingsData);
    if (!(favourites.success && settings.success)) {
      throw invalidResponse();
    }
    return {
      ok: true,
      value: {
        favourites: favourites.data.data.map(toProduct),
        products,
        truncated: products.length < serverCount,
        vat: {
          registered: settings.data.vat_registered,
          standardRateBp: settings.data.standard_rate_bp,
        },
      },
    };
  } catch (error) {
    return failed(error, "shopkeeper-catalogue", "till");
  }
}

/** A product's units, smallest first: the cashier picks one to sell in. */
export async function loadUnits(
  session: ShopSession,
  businessId: string,
  productId: string
): Promise<Outcome<TillUnit[]>> {
  try {
    const data = await session.call(
      async () =>
        (
          await commerceOrgListUnits({
            path: { product_id: productId },
            query: { page: 1, size: 50 },
            headers: organisation(businessId),
            signal: signal(),
          })
        ).data
    );
    const parsed = commerceOrgListUnitsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    if (parsed.data.data.length === 0) {
      return { ok: false, problem: { kind: "no-unit" } };
    }
    return {
      ok: true,
      value: parsed.data.data.map((unit) => ({
        id: unit.id,
        name: unit.name,
        unitsPerUnit: unit.units_per_unit,
      })),
    };
  } catch (error) {
    return failed(error, "shopkeeper-units", "till");
  }
}

/**
 * What a call that may have changed the server came to. The caller never trusts a
 * status to mean "nothing happened"; it checks the sale (`getSale`) instead.
 */
export type SendOutcome =
  | { readonly kind: "ok"; readonly receipt: Receipt }
  /** A 2xx whose body failed the schema. */
  | { readonly kind: "unreadable" }
  /** The server answered with this status. */
  | {
      readonly kind: "http";
      readonly problem: Problem;
      readonly status: number;
    }
  /** Transport error, timeout or anything else after the request left. */
  | { readonly kind: "lost"; readonly problem: Problem };

async function send(
  session: ShopSession,
  run: () => Promise<unknown>,
  area: string
): Promise<SendOutcome> {
  try {
    const data = await session.call(run);
    const parsed = salePublicSchema.safeParse(data);
    return parsed.success
      ? { kind: "ok", receipt: parsed.data }
      : { kind: "unreadable" };
  } catch (error) {
    if (isHttpError(error)) {
      return {
        kind: "http",
        status: error.status,
        problem: problemOf(error, area, "till"),
      };
    }
    if (error instanceof Error && error.name === "SessionEndedError") {
      return { kind: "http", status: 401, problem: { kind: "session-ended" } };
    }
    return { kind: "lost", problem: problemOf(error, area, "till") };
  }
}

/** Records a cash sale from a stored body. The same id is safe to send again. */
export function recordSale(
  session: ShopSession,
  businessId: string,
  body: SaleBody
): Promise<SendOutcome> {
  return send(
    session,
    async () =>
      (
        await commerceOrgCreateSale({
          body,
          headers: {
            ...organisation(businessId),
            "Idempotency-Key": body.id,
          },
          signal: signal(),
        })
      ).data,
    "shopkeeper-sale"
  );
}

/** Reads a sale by its client id: the server's own answer to "was it recorded?". */
export function getSale(
  session: ShopSession,
  businessId: string,
  saleId: string
): Promise<SendOutcome> {
  return send(
    session,
    async () =>
      (
        await commerceOrgGetSale({
          path: { sale_id: saleId },
          headers: organisation(businessId),
          signal: signal(),
        })
      ).data,
    "shopkeeper-sale-check"
  );
}

/** Voids a sale. The same `voidId` is safe to send again. */
export function voidSale(
  session: ShopSession,
  businessId: string,
  input: { readonly saleId: string; readonly voidId: string }
): Promise<SendOutcome> {
  return send(
    session,
    async () =>
      (
        await commerceOrgVoidSale({
          path: { sale_id: input.saleId },
          body: { id: input.voidId },
          headers: {
            ...organisation(businessId),
            "Idempotency-Key": input.voidId,
          },
          signal: signal(),
        })
      ).data,
    "shopkeeper-void"
  );
}

/** One Grenada day of sales (the server's "today" when no date is given). */
export async function loadDay(
  session: ShopSession,
  businessId: string,
  page: number
): Promise<Outcome<DaySales>> {
  try {
    const data = await session.call(
      async () =>
        (
          await commerceOrgListSales({
            query: { page, size: DAY_PAGE_SIZE },
            headers: organisation(businessId),
            signal: signal(),
          })
        ).data
    );
    const parsed = commerceOrgListSalesResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return {
      ok: true,
      value: {
        date: parsed.data.date,
        count: parsed.data.count,
        saleCount: parsed.data.sale_count,
        voidCount: parsed.data.void_count,
        totalMinor: parsed.data.total_minor,
        sales: parsed.data.data,
      },
    };
  } catch (error) {
    return failed(error, "shopkeeper-day", "till");
  }
}
