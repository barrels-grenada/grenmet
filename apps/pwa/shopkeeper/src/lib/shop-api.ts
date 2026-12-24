// The Shop Keeper calls: the sign-in redeem (ADR-0086) and the person's businesses.
// Every answer must match the generated schema before a screen shows it. The organisation is named in X-Barrels-Organisation.

import {
  commerceListMyOrganisations,
  commerceListMyOrganisationsResponseSchema,
} from "@barrelsgd/api-client";
import { redeemCode } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Outcome } from "@/lib/problems";
import { failed, invalidResponse } from "@/lib/problems";
import type { ShopSession } from "@/lib/session";
import { parseLogin } from "@/lib/session";

/** The app's key in the registry (`AppDefinition.key`). */
export const SHOP_APP = "shopkeeper";

const REQUEST_TIMEOUT_MS = 15_000;

export interface BusinessChoice {
  readonly id: string;
  readonly name: string;
  readonly role: "owner" | "admin" | "member";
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
  session: ShopSession,
  origin: string,
  authUrl: string,
  result: SignInReturn
): Promise<Outcome<true>> {
  try {
    const login = await redeemCode({
      apiUrl: `${origin}/api/v1`,
      code: result.code,
      config: { app: SHOP_APP, authUrl, redirectUri: returnAddress() },
      fetcher: (url, init) =>
        fetch(
          new Request(url, {
            ...init,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          })
        ),
      parse: parseLogin,
      state: result.state,
      verifier: result.verifier,
    });
    await session.takeOver(login);
    return { ok: true, value: true };
  } catch (error) {
    return failed(error, "shopkeeper-sign-in", "verify");
  }
}

/** The businesses this person may use Shop Keeper for, by name. */
export async function listBusinesses(
  session: ShopSession
): Promise<Outcome<BusinessChoice[]>> {
  try {
    const data = await session.call(async () => {
      const response = await commerceListMyOrganisations({
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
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
    return failed(error, "shopkeeper-businesses");
  }
}
