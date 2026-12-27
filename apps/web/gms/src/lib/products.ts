import "server-only";
import type {
  IssuedProducts,
  PublicCurrentConditions,
  PublicForecast,
  PublicMonthSummary,
  PublicProductDetail,
  PublicPublishedProduct,
  SectorOutlook,
} from "@barrelsgd/api-client";
import {
  issuedProductsSchema,
  publicCurrentConditionsSchema,
  publicForecastSchema,
  publicMonthSummaryResponseSchema,
  publicProductDetailSchema,
  publishedProductsSchema,
  sectorOutlookSchema,
} from "@barrelsgd/api-client";
import type { ProductKind } from "@barrelsgd/gms/products";
import { cache } from "react";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";
import { sharedRead } from "@/lib/shared-read";

export type ProductsResult =
  | { status: "ok"; products: PublicPublishedProduct[] }
  | { status: "unavailable"; products: [] };

export function endpoint(path: string, domain = "wxproducts") {
  const configured = env.AUTH_API_V1_STR.trim() || "/api/v1";
  const prefix = configured.startsWith("/") ? configured : `/${configured}`;
  const normalized = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return new URL(`${normalized}/${domain}/public/${path}`, env.AUTH_API_URL);
}
const requestOptions = () => ({
  cache: "no-store" as const,
  credentials: "omit" as const,
  redirect: "manual" as const,
  signal: AbortSignal.timeout(5000),
});

const isRead = (value: unknown) => value !== null;

export const fetchPublishedProducts = cache(
  (kind?: ProductKind): Promise<ProductsResult> =>
    sharedRead(`products:${kind ?? ""}`, () => readPublishedProducts(kind), {
      isGood: ({ status }) => status === "ok",
    })
);

async function readPublishedProducts(
  kind?: ProductKind
): Promise<ProductsResult> {
  try {
    const url = endpoint("products");
    if (kind) url.searchParams.set("kind", kind);
    const response = await fetch(url, requestOptions());
    if (!response.ok) return { status: "unavailable", products: [] };
    const parsed = publishedProductsSchema.safeParse(await response.json());
    if (!parsed.success) {
      reportError(parsed.error, "gms-products-contract");
      return { status: "unavailable", products: [] };
    }
    return { status: "ok", products: parsed.data.products };
  } catch (error) {
    reportError(error, "gms-products");
    return { status: "unavailable", products: [] };
  }
}

export type ProductResult =
  | { status: "ok"; product: PublicProductDetail }
  | { status: "not-found" }
  | { status: "unavailable" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * One published product by id, for pages and editorial links. Stays readable
 * after it expires (`current` false); withdrawn or unknown ids are not found.
 */
export const fetchPublishedProduct = cache(async function fetchPublishedProduct(
  id: string
): Promise<ProductResult> {
  if (!UUID.test(id)) return { status: "not-found" };
  try {
    const response = await fetch(
      endpoint(`products/${encodeURIComponent(id)}`),
      requestOptions()
    );
    if (response.status === 404) return { status: "not-found" };
    if (!response.ok) return { status: "unavailable" };
    const parsed = publicProductDetailSchema.safeParse(await response.json());
    if (!parsed.success) {
      reportError(parsed.error, "gms-product-contract");
      return { status: "unavailable" };
    }
    return { status: "ok", product: parsed.data };
  } catch (error) {
    reportError(error, "gms-product");
    return { status: "unavailable" };
  }
});

export const fetchPublicForecast = cache(
  (): Promise<PublicForecast | null> =>
    sharedRead("forecast", readPublicForecast, { isGood: isRead })
);

async function readPublicForecast(): Promise<PublicForecast | null> {
  try {
    const response = await fetch(endpoint("forecast"), requestOptions());
    if (!response.ok) return null;
    const parsed = publicForecastSchema.safeParse(await response.json());
    if (!parsed.success) {
      reportError(parsed.error, "gms-forecast-contract");
      return null;
    }
    return parsed.data;
  } catch (error) {
    reportError(error, "gms-forecast");
    return null;
  }
}

/** How many days ahead the sector card ("What it means for you") looks. */
export const SECTOR_OUTLOOK_DAYS = 7;

/**
 * Alerts and warnings for the coming week, tagged by sector. Null on any
 * failure: callers must say the outlook is unavailable, never show an all-clear.
 */
export const fetchSectorOutlook = cache(
  (): Promise<SectorOutlook | null> =>
    sharedRead("sector-outlook", readSectorOutlook, { isGood: isRead })
);

async function readSectorOutlook(): Promise<SectorOutlook | null> {
  try {
    const url = endpoint("sector-outlook");
    url.searchParams.set("days", String(SECTOR_OUTLOOK_DAYS));
    const response = await fetch(url, requestOptions());
    if (!response.ok) return null;
    const parsed = sectorOutlookSchema.safeParse(await response.json());
    if (!parsed.success) {
      reportError(parsed.error, "gms-sector-outlook-contract");
      return null;
    }
    return parsed.data;
  } catch (error) {
    reportError(error, "gms-sector-outlook");
    return null;
  }
}

/** Latest MBIA reading from the observation register; null on any failure. */
export const fetchCurrentConditions = cache(
  (): Promise<PublicCurrentConditions | null> =>
    sharedRead("current", readCurrentConditions, { isGood: isRead })
);

async function readCurrentConditions(): Promise<PublicCurrentConditions | null> {
  try {
    const response = await fetch(
      endpoint("current", "eregister"),
      requestOptions()
    );
    if (!response.ok) return null;
    const parsed = publicCurrentConditionsSchema.safeParse(
      await response.json()
    );
    if (!parsed.success) {
      reportError(parsed.error, "gms-current-contract");
      return null;
    }
    return parsed.data;
  } catch (error) {
    reportError(error, "gms-current");
    return null;
  }
}

/** MBIA month-to-date summary; null when there are no readings or on any failure. */
export const fetchMonthSummary = cache(
  (month?: string): Promise<PublicMonthSummary | null> =>
    sharedRead(`month:${month ?? ""}`, () => readMonthSummary(month), {
      isGood: isRead,
    })
);

async function readMonthSummary(
  month?: string
): Promise<PublicMonthSummary | null> {
  try {
    const url = endpoint("month-summary", "eregister");
    if (month) url.searchParams.set("month", month);
    const response = await fetch(url, requestOptions());
    if (!response.ok) return null;
    const parsed = publicMonthSummaryResponseSchema.safeParse(
      await response.json()
    );
    if (!parsed.success) {
      reportError(parsed.error, "gms-month-summary-contract");
      return null;
    }
    return parsed.data.summary ?? null;
  } catch (error) {
    reportError(error, "gms-month-summary");
    return null;
  }
}

export type IssuedResult =
  | { status: "ok"; products: IssuedProducts["products"] }
  | { status: "unavailable" };

/** The most recently issued products, current or expired, for the RSS feed. */
export async function fetchIssuedProducts(limit = 20): Promise<IssuedResult> {
  try {
    const url = endpoint("issued-products");
    url.searchParams.set("limit", String(limit));
    const response = await fetch(url, requestOptions());
    if (!response.ok) return { status: "unavailable" };
    const parsed = issuedProductsSchema.safeParse(await response.json());
    if (!parsed.success) {
      reportError(parsed.error, "gms-issued-contract");
      return { status: "unavailable" };
    }
    return { status: "ok", products: parsed.data.products };
  } catch (error) {
    reportError(error, "gms-issued");
    return { status: "unavailable" };
  }
}

/**
 * The published PDF of one product, passed through from FastAPI so it is
 * served from this site's own domain. Status, type and file name pass through.
 * An upstream redirect or unreachable API returns 503.
 */
export async function proxyProductPdf(id: string): Promise<Response> {
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });
  try {
    const upstream = await fetch(
      endpoint(`products/${encodeURIComponent(id)}/pdf`),
      { ...requestOptions(), signal: AbortSignal.timeout(30_000) }
    );
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      throw new Error(`Unexpected product PDF redirect (${upstream.status})`);
    }
    const headers = new Headers({ "Cache-Control": "no-store" });
    for (const name of [
      "content-type",
      "content-disposition",
      "x-content-type-options",
    ]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    reportError(error, "gms-product-pdf");
    return new Response("Product PDF unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
