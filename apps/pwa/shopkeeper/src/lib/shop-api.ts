// The Shop Keeper calls: sign-in by emailed code and the person's businesses.
// Every answer must match the generated schema before a screen shows it. The organisation is named in X-Barrels-Organisation.

import {
  authAppEmailCodeStart,
  authAppEmailCodeVerify,
  commerceListMyOrganisations,
  commerceListMyOrganisationsResponseSchema,
} from "@barrelsgd/api-client";
import { failed, invalidResponse, type Outcome } from "@/lib/problems";
import { parseLogin, type ShopSession } from "@/lib/session";

/** The app's name in the sign-in routes (`/auth/apps/{app}/...`). */
export const SHOP_APP = "shopkeeper";

const REQUEST_TIMEOUT_MS = 15_000;

export interface BusinessChoice {
  readonly id: string;
  readonly name: string;
  readonly role: "owner" | "admin" | "member";
}

/** Asks for a 6-digit code by email. The reply is the same for every address. */
export async function requestEmailCode(
  session: ShopSession,
  email: string
): Promise<Outcome<true>> {
  session.prepare();
  try {
    await authAppEmailCodeStart({
      path: { app: SHOP_APP },
      body: { email },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { ok: true, value: true };
  } catch (error) {
    return failed(error, "shopkeeper-sign-in");
  }
}

/**
 * Checks the emailed code and, when it passes, stores the session on `session`.
 * An account with an authenticator also needs `totpCode` (a one-time or recovery
 * code); an account without one signs in with the email code alone.
 */
export async function verifyEmailCode(
  session: ShopSession,
  email: string,
  code: string,
  totpCode?: string
): Promise<Outcome<true>> {
  session.prepare();
  try {
    const { data } = await authAppEmailCodeVerify({
      path: { app: SHOP_APP },
      body: totpCode ? { email, code, totp_code: totpCode } : { email, code },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    session.adopt(parseLogin(data));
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
