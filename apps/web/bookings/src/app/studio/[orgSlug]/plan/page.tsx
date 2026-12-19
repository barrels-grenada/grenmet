import { EmptyState } from "@barrelsgd/admin-kit/components/empty-state";
import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type {
  AppSubscriptionPublic,
  BookingsPricing,
} from "@barrelsgd/api-client";
import {
  BARRELS_SUPPORT_EMAIL,
  BARRELS_SUPPORT_HREF,
} from "@barrelsgd/ui/lib/support";
import type { Metadata } from "next";
import { ManageBillingButton } from "@/components/studio/plan/manage-billing-button";
import { PriceList } from "@/components/studio/plan/price-list";
import { QuoteForm } from "@/components/studio/plan/quote-form";
import { StartSubscriptionButton } from "@/components/studio/plan/start-subscription-button";
import { StudioAlert } from "@/components/studio/studio-alert";
import { CARD } from "@/components/studio/studio-ui";
import {
  billingFailure,
  billingFailureNeedsReport,
  PLAN_ADMIN_REQUIRED,
} from "@/lib/billing-errors";
import {
  BILLING_CANCEL_NOTE,
  BOOKINGS_PLAN_KEY,
  bookingsSubscription,
  canOpenBillingPortal,
  checkoutAction,
  checkoutReturn,
  checkoutReturnCopy,
  PLAN_CURRENCY,
  planCopy,
  planState,
  quoteChoice,
} from "@/lib/billing-plan";
import { reportError } from "@/lib/report-error";
import type { StudioSession } from "@/lib/session";
import { requireSession } from "@/lib/session";
import { getBookingsPricing, listAppSubscriptions } from "@/lib/studio-api";
import type { StudioFailure } from "@/lib/studio-errors";
import { loadOrganisation } from "@/lib/studio-page";
import { canManageBookings } from "@/lib/studio-view";
import { availability } from "./purchasable";

export const metadata: Metadata = {
  title: "Plan & billing",
};

type SubscriptionRead =
  | {
      ok: true;
      subscriptions: AppSubscriptionPublic[];
      purchasable: string[] | undefined;
    }
  | { ok: false; failure: StudioFailure };

/** The person's subscription rows. A failed read is shown as a failure, never as "none". */
async function readSubscriptions(
  session: StudioSession,
  organisationId: string
): Promise<SubscriptionRead> {
  try {
    const list = await listAppSubscriptions(
      session.accessToken,
      organisationId
    );
    return {
      ok: true,
      subscriptions: list.data,
      purchasable: list.purchasable,
    };
  } catch (error) {
    const failure = billingFailure(error);
    if (billingFailureNeedsReport(error)) {
      reportError(error, "studio");
    }
    return { ok: false, failure };
  }
}

/** The price list with the chosen quote. A failed read says so, never a made-up price. */
async function readPricing(
  choice: ReturnType<typeof quoteChoice>
): Promise<BookingsPricing | null> {
  try {
    return await getBookingsPricing(choice);
  } catch (error) {
    reportError(error, "studio");
    return null;
  }
}

/** A repeated query value is no value, as it was before the quote form. */
function singleParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? undefined : value;
}

/** Why there is no checkout button, when the plan or the chosen options cannot be bought yet. */
function OfferNote({
  offer,
  wanted,
}: {
  offer: ReturnType<typeof availability>;
  wanted: boolean;
}) {
  if (!wanted || offer === "ready") {
    return null;
  }
  if (offer === "options") {
    return (
      <EmptyState
        description="This number of logins or Premium cannot be bought online yet. Choose one login without Premium to start now, or tell Barrels what you need."
        title="This choice is not available yet"
      />
    );
  }
  return (
    <EmptyState
      description="You can start the Bookings plan here once paid plans open. Nothing is charged until then."
      title="Paid plans open soon"
    />
  );
}

function PricingBlock({
  action,
  choice,
  pricing,
}: {
  action: string;
  choice: ReturnType<typeof quoteChoice>;
  pricing: BookingsPricing | null;
}) {
  if (!pricing) {
    return (
      <p
        className="border-destructive/40 bg-destructive/10 rounded-2xl border p-4"
        role="alert"
      >
        We could not load the prices just now. Reload the page. If it keeps
        happening, tell Barrels.
      </p>
    );
  }
  return (
    <>
      <PriceList pricing={pricing} />
      <QuoteForm
        action={action}
        premium={choice.premium}
        staffLogins={choice.staffLogins}
      />
    </>
  );
}

interface PlanPageProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{
    checkout?: string | string[];
    logins?: string | string[];
    premium?: string | string[];
  }>;
}

/** Owners and admins see the plan; members see why they cannot, and nothing else. */
export default async function PlanPage({
  params,
  searchParams,
}: PlanPageProps) {
  const { orgSlug } = await params;
  const { checkout, logins, premium } = await searchParams;
  const choice = quoteChoice(logins, premium);
  const here = `/studio/${orgSlug}/plan`;
  const session = await requireSession(here);

  const org = await loadOrganisation(session, orgSlug, here);
  if (!org.ok) {
    return <StudioAlert backHref="/studio" failure={org.failure} />;
  }
  if (!canManageBookings(org.value.role)) {
    return (
      <StudioAlert
        backHref={`/studio/${orgSlug}/agenda`}
        backLabel="Back to the agenda"
        failure={PLAN_ADMIN_REQUIRED}
      />
    );
  }

  const [read, pricing] = await Promise.all([
    readSubscriptions(session, org.value.id),
    readPricing(choice),
  ]);
  const returned = checkoutReturn(singleParam(checkout));
  const subscription = read.ok
    ? bookingsSubscription(read.subscriptions)
    : undefined;
  const state = planState(subscription);
  // Subscribe is offered only when the API says this plan can be bought now. The
  // checkout answers 503 until Stripe is configured, so a plan that is not listed
  // as purchasable shows the "open soon" note instead of any checkout button.
  const wanted = read.ok ? checkoutAction(state) : null;
  const offer = read.ok
    ? availability(read.purchasable, BOOKINGS_PLAN_KEY, PLAN_CURRENCY, choice)
    : "closed";
  const purchasable = offer === "ready";
  // Checkout is offered only with a loaded price list, so nobody starts a plan
  // whose price they could not see.
  const action = purchasable && pricing ? wanted : null;
  const comingSoon = wanted !== null && offer === "closed";
  const copy = planCopy(state);
  // An open checkout cannot be continued while paid plans are closed, so its
  // heading must not ask for an action.
  const heading =
    comingSoon && state.kind === "pending" ? "Checkout on hold" : copy.heading;

  return (
    <div className="space-y-6">
      <PageHeader title="Plan & billing" />

      {returned ? (
        <p className={`${CARD} text-foreground`} role="status">
          {checkoutReturnCopy(returned)}
        </p>
      ) : null}

      <section aria-labelledby="plan-price" className={`${CARD} space-y-2`}>
        <h2 className="text-foreground text-lg font-semibold" id="plan-price">
          Bookings plan
        </h2>
        <PricingBlock action={here} choice={choice} pricing={pricing} />
        <p className="text-foreground/80 text-sm">
          You pay on a secure Stripe checkout page.
        </p>
      </section>

      <section aria-labelledby="plan-status" className={`${CARD} space-y-3`}>
        <h2 className="text-foreground text-lg font-semibold" id="plan-status">
          Status
        </h2>
        {read.ok ? (
          <div className="space-y-1">
            <p className="font-semibold">{heading}</p>
            {comingSoon ? null : (
              <p className="text-foreground/80">{copy.detail}</p>
            )}
            {copy.supportLink ? (
              <p>
                <a
                  className="text-primary inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                  href={BARRELS_SUPPORT_HREF}
                >
                  Email {BARRELS_SUPPORT_EMAIL}
                </a>
              </p>
            ) : null}
          </div>
        ) : (
          <div
            className="border-destructive/40 bg-destructive/10 space-y-1 rounded-2xl border p-4"
            role="alert"
          >
            <p className="font-semibold">{read.failure.message}</p>
            <p className="text-foreground/80">{read.failure.nextStep}</p>
          </div>
        )}
        {action ? (
          <StartSubscriptionButton
            label={action.label}
            orgSlug={orgSlug}
            premium={choice.premium}
            staffLogins={choice.staffLogins}
          />
        ) : null}
        {read.ok && canOpenBillingPortal(state) ? (
          <div className="space-y-2">
            <ManageBillingButton orgSlug={orgSlug} />
            <p className="text-foreground/80 text-sm">{BILLING_CANCEL_NOTE}</p>
          </div>
        ) : null}
        <OfferNote offer={offer} wanted={wanted !== null} />
      </section>
    </div>
  );
}
