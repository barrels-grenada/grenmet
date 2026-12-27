// The Barrels Parking calls. Every answer must match the generated schema before a
// screen shows it. The business is named in X-Barrels-Organisation.

import type {
  CarparkFullness,
  CarparkInput,
  CarparkMyOrganisation,
  CarparkStaffList,
  CarparkStaffView,
} from "@barrelsgd/api-client";
import {
  carparkCreateCarPark,
  carparkListCarParks,
  carparkListMyOrganisations,
  carparkListMyOrganisationsResponseSchema,
  carparkRecordFullness,
  carparkStaffListSchema,
  carparkStaffViewSchema,
  carparkUpdateCarPark,
} from "@barrelsgd/api-client";
import { redeemCode } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Outcome } from "@/lib/problems";
import { failed, invalidResponse } from "@/lib/problems";
import type { AppSession } from "@/lib/session";
import { parseLogin } from "@/lib/session";

/** The app's name in the sign-in routes (`/auth/apps/{app}/...`). */
export const APP_KEY = "carpark";

const REQUEST_TIMEOUT_MS = 15_000;

export type BusinessChoice = Readonly<CarparkMyOrganisation>;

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

interface Schema<T> {
  readonly safeParse: (
    data: unknown
  ) =>
    | { readonly success: true; readonly data: T }
    | { readonly success: false };
}

/** One call for one business, checked against its generated schema. */
async function ask<T>(
  session: AppSession,
  area: string,
  schema: Schema<T>,
  run: () => Promise<{ readonly data: unknown }>
): Promise<Outcome<T>> {
  try {
    const data = await session.call(async () => (await run()).data);
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, area);
  }
}

const acting = (businessId: string) => ({
  "X-Barrels-Organisation": businessId,
});

/** The car parks, how full each was last, and what this person may do. */
export function listCarParks(
  session: AppSession,
  businessId: string
): Promise<Outcome<CarparkStaffList>> {
  return ask(session, "carpark-list", carparkStaffListSchema, () =>
    carparkListCarParks({ headers: acting(businessId), signal: signal() })
  );
}

/** Records for the car park as it was on the screen: changed since, it is refused. */
export function recordFullness(
  session: AppSession,
  businessId: string,
  carPark: Pick<CarparkStaffView, "id" | "revision">,
  level: CarparkFullness
): Promise<Outcome<CarparkStaffView>> {
  const tappedAt = Date.now();
  return ask(session, "carpark-record", carparkStaffViewSchema, () => {
    // Before every try: the phone may have slept while the session was renewed, and
    // timers stand still then. Sent late, an old tap would count as new.
    if (Date.now() - tappedAt > REQUEST_TIMEOUT_MS) {
      throw new DOMException("The tap is too old to send.", "TimeoutError");
    }
    return carparkRecordFullness({
      body: { level, revision: carPark.revision },
      headers: acting(businessId),
      path: { car_park_id: carPark.id },
      signal: signal(),
    });
  });
}

/** What the form holds. Every field is sent, so nothing is switched by leaving it out. */
export type CarParkDetails = Required<CarparkInput>;

/** Adds a car park, or changes `existing` as it was read. */
export function saveCarPark(
  session: AppSession,
  businessId: string,
  details: CarParkDetails,
  existing: CarparkStaffView | null
): Promise<Outcome<CarparkStaffView>> {
  const headers = acting(businessId);
  return ask(session, "carpark-save", carparkStaffViewSchema, () =>
    existing
      ? carparkUpdateCarPark({
          body: { ...details, revision: existing.revision },
          headers,
          path: { car_park_id: existing.id },
          signal: signal(),
        })
      : carparkCreateCarPark({ body: details, headers, signal: signal() })
  );
}
