// The Bookings price list and the worked quote, from the one price source (the
// API's `GET /billing/public/plans/bookings`, #2898). A server component: it only
// words the minor units it is given and holds no price of its own.

import type { BookingsPricing } from "@barrelsgd/api-client";
import {
  BASE_PLAN_FEATURES,
  planPriceLabel,
  planUsdNote,
  premiumFeatureLabel,
} from "@/lib/billing-plan";

function money(minor: number): string {
  return planPriceLabel(minor).replace(" a month", "");
}

export function PriceList({ pricing }: { pricing: BookingsPricing }) {
  const { quote } = pricing;
  return (
    <div className="space-y-6">
      <ul className="space-y-1">
        <li>
          <span className="font-semibold">
            {planPriceLabel(pricing.base_monthly_minor)}
          </span>{" "}
          for the business, with one staff login.
        </li>
        <li>
          <span className="font-semibold">
            {planPriceLabel(pricing.extra_login_monthly_minor)}
          </span>{" "}
          for each staff login after the first (front-desk logins count).
        </li>
        <li>
          <span className="font-semibold">
            Premium: {planPriceLabel(pricing.premium_monthly_minor)}
          </span>
          , flat, on top. Optional.
        </li>
      </ul>

      <div className="grid gap-6 sm:grid-cols-2">
        <section aria-labelledby="plan-base-keeps" className="space-y-2">
          <h3 className="font-semibold" id="plan-base-keeps">
            The base plan keeps
          </h3>
          <ul className="list-disc space-y-1 pl-5">
            {BASE_PLAN_FEATURES.map((feature) => (
              <li key={feature}>{feature}</li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="plan-premium-adds" className="space-y-2">
          <h3 className="font-semibold" id="plan-premium-adds">
            Premium adds (new features only)
          </h3>
          <ul className="list-disc space-y-1 pl-5">
            {pricing.premium_features.map((key) => (
              <li key={key}>
                {premiumFeatureLabel(key)}
                {key === "text_whatsapp_reminders"
                  ? `: ${pricing.premium_messages_included} messages a month included`
                  : ""}
                {(pricing.premium_features_available ?? []).includes(key)
                  ? ""
                  : " (coming soon)"}
              </li>
            ))}
          </ul>
        </section>
      </div>

      {quote ? (
        <section
          aria-labelledby="plan-quote"
          aria-live="polite"
          className="bg-muted/50 space-y-1 rounded-lg p-4"
        >
          <h3 className="font-semibold" id="plan-quote">
            Your quote
          </h3>
          <dl className="space-y-1">
            <div className="flex justify-between gap-4">
              <dt>Base plan</dt>
              <dd>{money(quote.base_minor)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>
                {quote.extra_logins === 1
                  ? "1 extra staff login"
                  : `${quote.extra_logins} extra staff logins`}
              </dt>
              <dd>{money(quote.extra_logins_minor)}</dd>
            </div>
            {quote.premium ? (
              <div className="flex justify-between gap-4">
                <dt>Premium</dt>
                <dd>{money(quote.premium_minor)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-4 border-t pt-1 font-semibold">
              <dt>Total each month</dt>
              <dd>{money(quote.total_minor)}</dd>
            </div>
          </dl>
          <p className="text-foreground/80 text-sm">
            {planUsdNote(quote.total_minor)}
          </p>
        </section>
      ) : null}
    </div>
  );
}
