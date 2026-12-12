// Whether the studio may offer Subscribe for a plan. The API lists `purchasable` as
// `plan_key:currency` strings and stays empty until Stripe is configured, so a
// missing or empty list means "not purchasable". Pure: shared by the page and tests.

/** The API's key for a plan in a currency, for example `bookings-monthly:XCD`. */
export function purchaseKey(planKey: string, currency: string): string {
  return `${planKey}:${currency}`;
}

/** True only when the list names this plan in this currency. */
export function isPurchasable(
  purchasable: readonly string[] | null | undefined,
  planKey: string,
  currency: string
): boolean {
  return purchasable?.includes(purchaseKey(planKey, currency)) ?? false;
}

/** The extra Stripe price keys the Bookings options need (#2898), beside the base plan. */
export const EXTRA_LOGIN_PLAN_KEY = "bookings-monthly-extra-login";
export const PREMIUM_PLAN_KEY = "bookings-monthly-premium";

export type Availability = "ready" | "options" | "closed";

/**
 * Whether checkout can start for this choice: `closed` when the base plan is not
 * purchasable, `options` when it is but the choice needs a per-login or Premium
 * price the API does not list (the checkout would answer 503), else `ready`.
 */
export function availability(
  purchasable: readonly string[] | null | undefined,
  planKey: string,
  currency: string,
  choice: { premium: boolean; staffLogins: number }
): Availability {
  if (!isPurchasable(purchasable, planKey, currency)) {
    return "closed";
  }
  const needsExtra = choice.staffLogins > 1;
  if (
    needsExtra &&
    !isPurchasable(purchasable, EXTRA_LOGIN_PLAN_KEY, currency)
  ) {
    return "options";
  }
  if (
    choice.premium &&
    !isPurchasable(purchasable, PREMIUM_PLAN_KEY, currency)
  ) {
    return "options";
  }
  return "ready";
}
