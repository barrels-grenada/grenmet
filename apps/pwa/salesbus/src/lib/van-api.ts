// The Salesbus calls: the sign-in redeem (ADR-0086), the person's businesses, the
// product list, routes, today's run, stop visits and the end-of-day summary.
// Every answer must match the generated schema before a screen shows it. The
// business is named in X-Barrels-Organisation.

import type {
  SalesbusRoutePublic,
  SalesbusRunPublic,
  SalesbusRunSummary,
  SalesbusVisitCreate,
  SalesbusVisitPublic,
} from "@barrelsgd/api-client";
import {
  commerceListMyOrganisations,
  commerceListMyOrganisationsResponseSchema,
  commerceOrgCreateSalesbusRoute,
  commerceOrgCreateSalesbusRouteResponseSchema,
  commerceOrgGetSalesbusRunSummary,
  commerceOrgGetSalesbusRunSummaryResponseSchema,
  commerceOrgListProducts,
  commerceOrgListProductsResponseSchema,
  commerceOrgListSalesbusRoutes,
  commerceOrgListSalesbusRoutesResponseSchema,
  commerceOrgListSalesbusRuns,
  commerceOrgListSalesbusRunsResponseSchema,
  commerceOrgListSalesbusVisits,
  commerceOrgListSalesbusVisitsResponseSchema,
  commerceOrgRecordSalesbusVisit,
  commerceOrgStartSalesbusRun,
  salesbusRunPublicSchema,
  salesbusVisitPublicSchema,
} from "@barrelsgd/api-client";
import { redeemCode } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Outcome } from "@/lib/problems";
import { failed, invalidResponse } from "@/lib/problems";
import type { VanSession } from "@/lib/session";
import { parseLogin } from "@/lib/session";

/** The app's name in the sign-in routes (`/auth/apps/{app}/...`). */
export const VAN_APP = "salesbus";

const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 100;

export interface BusinessChoice {
  readonly id: string;
  readonly name: string;
  readonly role: "owner" | "admin" | "member";
}

export interface ProductChoice {
  readonly currentPriceMinor: number | null;
  readonly id: string;
  readonly name: string;
}

function org(businessId: string): { "X-Barrels-Organisation": string } {
  return { "X-Barrels-Organisation": businessId };
}

function signal(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

/** What the return from auth.barrels.gd gave back, checked by `readCallback`. */
export interface SignInReturn {
  readonly code: string;
  readonly state: string;
  readonly verifier: string;
}

/** The app's return address: its own page, which the registry lists exactly. */
export function returnAddress(): string {
  return `${window.location.origin}/`;
}

/**
 * Swaps the one-use code and the PKCE verifier for the app's session (ADR-0086)
 * and stores it on `session`. Called only after the address was cleaned.
 */
export async function redeemSignIn(
  session: VanSession,
  origin: string,
  authUrl: string,
  result: SignInReturn
): Promise<Outcome<true>> {
  try {
    const login = await redeemCode({
      apiUrl: `${origin}/api/v1`,
      code: result.code,
      config: { app: VAN_APP, authUrl, redirectUri: returnAddress() },
      fetcher: (url, init) =>
        fetch(new Request(url, { ...init, signal: signal() })),
      parse: parseLogin,
      state: result.state,
      verifier: result.verifier,
    });
    await session.takeOver(login);
    return { ok: true, value: true };
  } catch (error) {
    return failed(error, "salesbus-sign-in", "verify");
  }
}

/** The businesses this person may use Salesbus for, by name. */
export async function listBusinesses(
  session: VanSession
): Promise<Outcome<BusinessChoice[]>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceListMyOrganisations({ signal: signal() });
      return response.data;
    });
    const parsed = commerceListMyOrganisationsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return {
      ok: true,
      value: parsed.data.map((row) => ({
        id: row.id,
        name: row.name,
        role: row.role,
      })),
    };
  } catch (error) {
    return failed(error, "salesbus-businesses");
  }
}

/** The business's products, each with the price in force now. */
export async function listProducts(
  session: VanSession,
  businessId: string
): Promise<Outcome<ProductChoice[]>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceOrgListProducts({
        query: { page: 1, size: PAGE_SIZE },
        headers: org(businessId),
        signal: signal(),
      });
      return response.data;
    });
    const parsed = commerceOrgListProductsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return {
      ok: true,
      value: parsed.data.data.map((product) => ({
        id: product.id,
        name: product.name,
        currentPriceMinor: product.current_price?.amount_minor ?? null,
      })),
    };
  } catch (error) {
    return failed(error, "salesbus-products");
  }
}

/** The business's routes, each with its stops in order. */
export async function listRoutes(
  session: VanSession,
  businessId: string
): Promise<Outcome<SalesbusRoutePublic[]>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceOrgListSalesbusRoutes({
        query: { page: 1, size: PAGE_SIZE },
        headers: org(businessId),
        signal: signal(),
      });
      return response.data;
    });
    const parsed = commerceOrgListSalesbusRoutesResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data.data };
  } catch (error) {
    return failed(error, "salesbus-routes");
  }
}

/** Adds a route. One idempotency key per attempt, so a double tap adds one route. */
export async function createRoute(
  session: VanSession,
  businessId: string,
  input: {
    readonly idempotencyKey: string;
    readonly name: string;
    readonly stops: readonly string[];
  }
): Promise<Outcome<SalesbusRoutePublic>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceOrgCreateSalesbusRoute({
        body: {
          name: input.name,
          stops: input.stops.map((label) => ({ label })),
        },
        headers: {
          ...org(businessId),
          "Idempotency-Key": input.idempotencyKey,
        },
        signal: signal(),
      });
      return response.data;
    });
    const parsed = commerceOrgCreateSalesbusRouteResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "salesbus-route-create");
  }
}

/** The runs on one Grenada date (default: the server's today when null). */
export async function listRuns(
  session: VanSession,
  businessId: string,
  runDate: string
): Promise<Outcome<SalesbusRunPublic[]>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceOrgListSalesbusRuns({
        query: { run_date: runDate, page: 1, size: PAGE_SIZE },
        headers: org(businessId),
        signal: signal(),
      });
      return response.data;
    });
    const parsed = commerceOrgListSalesbusRunsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data.data };
  } catch (error) {
    return failed(error, "salesbus-runs");
  }
}

/** Starts today's run of a route; the API returns the same run if it exists. */
export async function startRun(
  session: VanSession,
  businessId: string,
  routeId: string
): Promise<Outcome<SalesbusRunPublic>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceOrgStartSalesbusRun({
        body: { route_id: routeId },
        headers: org(businessId),
        signal: signal(),
      });
      return response.data;
    });
    const parsed = salesbusRunPublicSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "salesbus-run-start");
  }
}

/** Every visit recorded on a run. */
export async function listVisits(
  session: VanSession,
  businessId: string,
  runId: string
): Promise<Outcome<SalesbusVisitPublic[]>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceOrgListSalesbusVisits({
        path: { run_id: runId },
        headers: org(businessId),
        signal: signal(),
      });
      return response.data;
    });
    const parsed = commerceOrgListSalesbusVisitsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "salesbus-visits");
  }
}

/**
 * Records a stop's visit. The body carries the client-made visit id, so sending
 * the same body again returns the stored visit instead of a second one.
 */
export async function recordVisit(
  session: VanSession,
  businessId: string,
  runId: string,
  visit: SalesbusVisitCreate
): Promise<Outcome<SalesbusVisitPublic>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceOrgRecordSalesbusVisit({
        path: { run_id: runId },
        body: visit,
        headers: org(businessId),
        signal: signal(),
      });
      return response.data;
    });
    const parsed = salesbusVisitPublicSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "salesbus-visit-record");
  }
}

/** The end-of-day totals, computed by the server from the run's visits. */
export async function getSummary(
  session: VanSession,
  businessId: string,
  runId: string
): Promise<Outcome<SalesbusRunSummary>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceOrgGetSalesbusRunSummary({
        path: { run_id: runId },
        headers: org(businessId),
        signal: signal(),
      });
      return response.data;
    });
    const parsed =
      commerceOrgGetSalesbusRunSummaryResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "salesbus-summary");
  }
}
