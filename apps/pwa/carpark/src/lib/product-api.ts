// The Barrels Parking calls. Every answer must match the generated schema before a
// screen shows it. The business is named in X-Barrels-Organisation.

import type { CarparkOverview } from "@barrelsgd/api-client";
import {
  carparkGetOverview,
  carparkGetOverviewResponseSchema,
  carparkListMyOrganisations,
  carparkListMyOrganisationsResponseSchema,
} from "@barrelsgd/api-client";
import { redeemCode } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Outcome } from "@/lib/problems";
import { failed, invalidResponse } from "@/lib/problems";
import type { AppSession } from "@/lib/session";
import { parseLogin } from "@/lib/session";

/** The app's name in the sign-in routes (`/auth/apps/{app}/...`). */
export const APP_KEY = "carpark";

const REQUEST_TIMEOUT_MS = 15_000;

export interface BusinessChoice {
  readonly id: string;
  readonly name: string;
  readonly role: "owner" | "admin" | "member";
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
  session: AppSession,
  origin: string,
  authUrl: string,
  result: SignInReturn
): Promise<Outcome<true>> {
  try {
    const login = await redeemCode({
      apiUrl: `${origin}/api/v1`,
      code: result.code,
      config: { app: APP_KEY, authUrl, redirectUri: returnAddress() },
      fetcher: (url, init) =>
        fetch(new Request(url, { ...init, signal: signal() })),
      parse: parseLogin,
      state: result.state,
      verifier: result.verifier,
    });
    await session.takeOver(login);
    return { ok: true, value: true };
  } catch (error) {
    return failed(error, "carpark-sign-in", "verify");
  }
}

/** The businesses this person may use Barrels Parking for, by name. */
export async function listBusinesses(
  session: AppSession
): Promise<Outcome<BusinessChoice[]>> {
  try {
    const data = await session.call(async () => {
      const response = await carparkListMyOrganisations({ signal: signal() });
      return response.data;
    });
    const parsed = carparkListMyOrganisationsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "carpark-businesses");
  }
}

/** The first screen's answer for one business. */
export async function getOverview(
  session: AppSession,
  businessId: string
): Promise<Outcome<CarparkOverview>> {
  try {
    const data = await session.call(async () => {
      const response = await carparkGetOverview({
        headers: { "X-Barrels-Organisation": businessId },
        signal: signal(),
      });
      return response.data;
    });
    const parsed = carparkGetOverviewResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "carpark-overview");
  }
}
