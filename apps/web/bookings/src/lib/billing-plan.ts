// The Barrels Bookings plan as the studio shows it, and the plain-words view of a
// subscription's status. Pure data and functions: no server or client imports, so
// the page, the action and the tests share one reading of the API's fields.
//
// Owner decisions (22 November, 10 December 2026): XCD only, with
// USD as a converted note, never a charge; Stripe test mode only for now. A free
// trial is per organisation (`trial_end` on the row, set by the server). This file
// only reads that field: it never assumes a trial exists for any business.

import type {
  AppSubscriptionPublic,
  AppSubscriptionStatus,
} from "@barrelsgd/api-client";
import { DEFAULT_TIMEZONE } from "@/lib/studio-view";

/** The plan key the checkout route takes (ADR-0065: Bookings is `bookings-monthly`). */
export const BOOKINGS_PLAN_KEY = "bookings-monthly";
/** The app the plan belongs to; the list also carries other apps' subscriptions. */
export const BOOKINGS_APP_KEY = "bookings";

/** The only currency the plan is sold in (owner decision above). */
export const PLAN_CURRENCY = "XCD";

/** XCD is pegged to USD at 2.70 per USD; the USD figure is a note, not a charge. */
const XCD_PER_USD = 2.7;

// The amounts are never held here: the price list is read from the API
// (`GET /billing/public/plans/bookings`, #2898), the one source of truth. These
// helpers only word the minor units the API returns.

/** "XCD 30 a month". Whole dollars drop the cents. */
export function planPriceLabel(amountMinor: number): string {
  const major = amountMinor / 100;
  const amount = Number.isInteger(major) ? String(major) : major.toFixed(2);
  return `XCD ${amount} a month`;
}

/** "about USD 11.11 a month", converted at the fixed peg. Shown for reference only. */
export function planUsdNote(amountMinor: number): string {
  const usd = amountMinor / 100 / XCD_PER_USD;
  return `about USD ${usd.toFixed(2)} a month, for reference. You pay in XCD.`;
}

/** The most staff logins the quote and checkout take; the API refuses more. */
export const MAX_STAFF_LOGINS = 100;

const LOGIN_COUNT = /^\d{1,3}$/u;

export interface QuoteChoice {
  premium: boolean;
  staffLogins: number;
}

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The staff-login count and Premium choice from the page's query (`?logins=3&premium=1`)
 * or a form. Anything that is not a whole number from 1 to 100 reads as 1, so a
 * bad link never reaches the API as a 422.
 */
export function quoteChoice(
  logins: string | string[] | undefined,
  premium: string | string[] | undefined
): QuoteChoice {
  const raw = firstValue(logins) ?? "";
  const count = LOGIN_COUNT.test(raw) ? Number(raw) : 1;
  return {
    staffLogins: count >= 1 && count <= MAX_STAFF_LOGINS ? count : 1,
    premium: ["1", "on", "true"].includes(firstValue(premium) ?? ""),
  };
}

/** What Premium adds, by the API's stable feature keys. New features only. */
export const PREMIUM_FEATURE_LABELS: Record<string, string> = {
  text_whatsapp_reminders: "Text and WhatsApp reminders",
  full_branding: "Full branding: your logo and your own domain",
  locations: "More than one location",
  marketing: "Marketing: rebooking nudges and text campaigns",
};

/** A feature key the page has no words for yet reads as plain words, never blank. */
export function premiumFeatureLabel(key: string): string {
  return PREMIUM_FEATURE_LABELS[key] ?? key.replaceAll("_", " ");
}

/** What the base plan keeps for everyone: nothing that exists today is gated. */
export const BASE_PLAN_FEATURES: readonly string[] = [
  "Email reminders",
  "Brand colour",
  "Waitlist",
  "Everything else Bookings does today",
];

/** The subscription that matters for this app: the newest one for Bookings. */
export function bookingsSubscription(
  subscriptions: readonly AppSubscriptionPublic[]
): AppSubscriptionPublic | undefined {
  // The API lists newest first; the first Bookings row is the current one.
  return subscriptions.find((item) => item.app_key === BOOKINGS_APP_KEY);
}

/** What the studio can say about the plan, decided from one subscription row. */
export type PlanState =
  | { kind: "none" }
  | { kind: "pending" }
  | { kind: "trial"; endsOn: string }
  | { kind: "active"; renewsOn: string | null }
  | { kind: "ending"; endsOn: string | null }
  | { kind: "past_due" }
  | { kind: "unpaid" }
  | { kind: "cancelled" };

/** Maps a row to a state. `now` is injected so a trial that has ended reads as active. */
export function planState(
  subscription: AppSubscriptionPublic | undefined,
  now: Date = new Date()
): PlanState {
  if (!subscription) {
    return { kind: "none" };
  }
  const status: AppSubscriptionStatus = subscription.status;
  switch (status) {
    case "incomplete":
      return { kind: "pending" };
    case "past_due":
      return { kind: "past_due" };
    case "unpaid":
      return { kind: "unpaid" };
    case "canceled":
      return { kind: "cancelled" };
    case "active": {
      const periodEnd = subscription.current_period_end;
      if (subscription.cancel_at_period_end) {
        return { kind: "ending", endsOn: periodEnd ?? subscription.trial_end };
      }
      const trialEnd = subscription.trial_end;
      if (trialEnd && new Date(trialEnd).getTime() > now.getTime()) {
        return { kind: "trial", endsOn: trialEnd };
      }
      return { kind: "active", renewsOn: periodEnd };
    }
    default:
      // A status this app does not know yet: say nothing false about the plan.
      return { kind: "none" };
  }
}

/** A day on the business calendar, for example "15 December 2026". */
export function formatPlanDay(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: DEFAULT_TIMEZONE,
  }).format(new Date(iso));
}

export interface PlanCopy {
  detail: string;
  heading: string;
  /** True when the page should offer the support mailbox beside the detail. */
  supportLink?: boolean;
}

/** The status in plain words. Every state has a heading, so the section is never empty. */
export function planCopy(state: PlanState): PlanCopy {
  switch (state.kind) {
    case "none":
      return {
        heading: "No subscription yet",
        detail:
          "Start the Bookings plan when you are ready. Payment is on a secure Stripe page.",
      };
    case "pending":
      return {
        heading: "Checkout not finished",
        detail:
          "Your checkout is still open. Continue it to start the subscription.",
      };
    case "trial":
      return {
        heading: "Free trial",
        detail: `Your free trial ends on ${formatPlanDay(state.endsOn)}. Then the price shown on this page applies.`,
      };
    case "active":
      return {
        heading: "Active",
        detail: state.renewsOn
          ? `Renews on ${formatPlanDay(state.renewsOn)}.`
          : "Your subscription is active.",
      };
    case "ending":
      return {
        heading: "Ending",
        detail: state.endsOn
          ? `Ends on ${formatPlanDay(state.endsOn)}. It will not renew after that.`
          : "It will not renew after the current period.",
      };
    case "past_due":
      return {
        heading: "Payment overdue",
        detail:
          "The last payment did not go through. Email support to sort it out.",
        supportLink: true,
      };
    case "unpaid":
      return {
        heading: "Unpaid",
        detail:
          "Payments have stopped, so the plan is paused. Email support to restart it.",
        supportLink: true,
      };
    case "cancelled":
      return {
        heading: "Cancelled",
        detail: "This plan is cancelled. You can start it again below.",
      };
    default:
      // Unreachable with the union above; kept so a new state never shows a blank section.
      return {
        heading: "No subscription yet",
        detail:
          "Start the Bookings plan when you are ready. Payment is on a secure Stripe page.",
      };
  }
}

/** Whether the studio offers the checkout button, and with which words. */
export function checkoutAction(
  state: PlanState
): { label: "Start subscription" | "Continue checkout" } | null {
  switch (state.kind) {
    case "none":
    case "cancelled":
      return { label: "Start subscription" };
    case "pending":
      return { label: "Continue checkout" };
    default:
      return null;
  }
}

/**
 * The redirect target must be Stripe's hosted Checkout over HTTPS. The API builds
 * the URL, but the studio does not send a browser anywhere the API did not name.
 */
export function isStripeCheckoutUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "checkout.stripe.com";
  } catch {
    return false;
  }
}

/** The query value Stripe's return URLs carry back to the plan page. */
export const CHECKOUT_RETURN_PARAM = "checkout";

export type CheckoutReturn = "success" | "cancelled" | null;

/** Reads `?checkout=` from the plan page. Anything else is no banner. */
export function checkoutReturn(value: string | undefined): CheckoutReturn {
  if (value === "success" || value === "cancelled") {
    return value;
  }
  return null;
}

/**
 * The banner words for a return. Success is not yet a paid plan: the webhook
 * records it, so the status below may still read "Checkout not finished" for a
 * moment. The copy says so.
 */
export function checkoutReturnCopy(
  result: Exclude<CheckoutReturn, null>
): string {
  if (result === "success") {
    return "Thank you. Stripe has your checkout. The plan status below updates once Stripe confirms the payment, usually within a minute.";
  }
  return "Checkout was cancelled. Nothing was charged.";
}

/**
 * Whether the studio offers Manage billing (Stripe Customer Portal): a subscription
 * that is still running, in its trial, ending at period end, or past due. A cancelled,
 * unpaid, pending or missing plan has no portal to open.
 */
export function canOpenBillingPortal(state: PlanState): boolean {
  switch (state.kind) {
    case "trial":
    case "active":
    case "ending":
    case "past_due":
      return true;
    default:
      return false;
  }
}

/** What the page says beside Manage billing: the cancellation terms, in plain words. */
export const BILLING_CANCEL_NOTE =
  "Cancelling stops the plan at the end of the paid period. There is no refund for the current month.";

/**
 * The redirect target for the Customer Portal must be Stripe's billing page over
 * HTTPS. The API builds the URL, but the studio does not send a browser anywhere else.
 */
export function isBillingPortalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "billing.stripe.com";
  } catch {
    return false;
  }
}
