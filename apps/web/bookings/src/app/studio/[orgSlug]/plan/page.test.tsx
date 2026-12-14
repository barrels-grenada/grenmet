import type { AppSubscriptionPublic } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, ORG_ID, session } from "@/test/studio";

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(() => Promise.resolve(session)),
}));
vi.mock("@/lib/studio-api", () => ({
  findOrganisation: vi.fn(),
  getBookingsPricing: vi.fn(),
  listAppSubscriptions: vi.fn(),
  startAppSubscriptionCheckout: vi.fn(),
}));
vi.mock("./actions", () => ({
  openBillingPortalAction: vi.fn(),
  startSubscriptionAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

import {
  findOrganisation,
  getBookingsPricing,
  listAppSubscriptions,
} from "@/lib/studio-api";
import PlanPage from "./page";

const SLUG = "sea-salt";
const params = Promise.resolve({ orgSlug: SLUG });
const PURCHASABLE = "bookings-monthly:XCD";
const NO_ACCESS = /Only the business owner or an admin can manage the plan/u;
const SUPPORT_LINK = "Email support@barrels.gd";
const USD_NOTE = /about USD 11\.11 a month, for reference/u;
const FREE_TRIAL_2099 = /Your free trial ends on 23 December 2099/u;
const ENDS_ON = /Ends on 23 December 2026/u;
const CANCEL_TERMS =
  "Cancelling stops the plan at the end of the paid period. There is no refund for the current month.";
const CONFIRMS_PAYMENT = /once Stripe confirms the payment/u;
const NOTHING_CHARGED = /Nothing was charged/u;
const SOON_TITLE = "Paid plans open soon";
const PREMIUM_PRICE = /Premium: XCD 30 a month/u;
const LOCATIONS = /More than one location \(coming soon\)/u;
const COMING_SOON = /\(coming soon\)/u;
const PREMIUM_ADDS = /Premium adds/u;
const TEXT_REMINDERS = /Text and WhatsApp reminders: 200 messages a month/u;
const FULL_BRANDING = /Full branding/u;
const MARKETING = /Marketing/u;
const WAITLIST = /Waitlist/u;
const STAFF_LOGINS = /Staff logins/u;
const PRICES_FAILED = /We could not load the prices just now/u;
const START = { name: "Start subscription" };
const CONTINUE = { name: "Continue checkout" };
const MANAGE = { name: "Manage billing" };
// Any plan action; the quote form's "Update quote" is not one.
const PLAN_BUTTON = {
  name: /Start subscription|Continue checkout|Manage billing/u,
};

function row(
  overrides: Partial<AppSubscriptionPublic> = {}
): AppSubscriptionPublic {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    app_key: "bookings",
    plan_key: "bookings-monthly",
    channel: "stripe",
    status: "active",
    currency: "XCD",
    amount_minor: 3000,
    current_period_end: "2026-12-23T12:00:00Z",
    cancel_at_period_end: false,
    trial_end: null,
    created_at: "2026-11-22T10:00:00Z",
    ...overrides,
  };
}

/** The list body the API returns: rows plus the purchasable plan keys. */
function listing(
  data: AppSubscriptionPublic[],
  purchasable: string[] | undefined = [PURCHASABLE]
) {
  return { data, purchasable };
}

function role(value: "member" | "admin") {
  vi.mocked(findOrganisation).mockResolvedValue({
    id: ORG_ID,
    name: "Sea Salt Spa",
    slug: SLUG,
    role: value,
  });
}

async function renderPage(search: Record<string, string> = {}): Promise<void> {
  render(
    await PlanPage({
      params,
      searchParams: Promise.resolve(search),
    })
  );
}

/** The slice-1 price list, with the worked quote the API would return. */
function pricing(staffLogins = 1, premium = false) {
  const extra = staffLogins - 1;
  const premiumMinor = premium ? 3000 : 0;
  return {
    currency: "XCD" as const,
    base_monthly_minor: 2000,
    extra_login_monthly_minor: 1000,
    premium_monthly_minor: 3000,
    premium_messages_included: 200,
    premium_features_available: [],
    premium_features: [
      "text_whatsapp_reminders",
      "full_branding",
      "locations",
      "marketing",
    ],
    quote: {
      staff_logins: staffLogins,
      extra_logins: extra,
      premium,
      base_minor: 2000,
      extra_logins_minor: extra * 1000,
      premium_minor: premiumMinor,
      total_minor: 2000 + extra * 1000 + premiumMinor,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getBookingsPricing).mockImplementation((choice) =>
    Promise.resolve(pricing(choice.staffLogins, choice.premium))
  );
  role("admin");
  vi.mocked(listAppSubscriptions).mockResolvedValue(listing([]));
});

describe("/studio/[orgSlug]/plan", () => {
  it("shows the plan price, the USD note and the page heading", async () => {
    await renderPage({ logins: "2" });
    expect(
      screen.getByRole("heading", { level: 1, name: "Plan & billing" })
    ).toBeInTheDocument();
    expect(screen.getByText("XCD 20 a month")).toBeInTheDocument();
    expect(screen.getByText(USD_NOTE)).toBeInTheDocument();
  });

  it("says No subscription yet and offers Start subscription when the plan is purchasable", async () => {
    await renderPage();
    expect(screen.getByText("No subscription yet")).toBeInTheDocument();
    expect(screen.getByRole("button", START)).toBeInTheDocument();
    expect(screen.queryByText(SOON_TITLE)).not.toBeInTheDocument();
  });

  it("hides Subscribe and says paid plans open soon when purchasable is missing", async () => {
    // No `purchasable` key at all (an older API body): not purchasable.
    vi.mocked(listAppSubscriptions).mockResolvedValue({ data: [] });
    await renderPage();
    expect(screen.getByText("No subscription yet")).toBeInTheDocument();
    expect(screen.getByText(SOON_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", PLAN_BUTTON)).not.toBeInTheDocument();
  });

  it("hides Subscribe and says paid plans open soon when purchasable is empty", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(listing([], []));
    await renderPage();
    expect(screen.getByText(SOON_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", PLAN_BUTTON)).not.toBeInTheDocument();
  });

  it("does not treat another plan or currency as purchasable", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([], ["bookings-monthly:USD", "events-monthly:XCD"])
    );
    await renderPage();
    expect(screen.getByText(SOON_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", PLAN_BUTTON)).not.toBeInTheDocument();
  });

  it("hides Continue checkout too when the plan is not purchasable", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ status: "incomplete" })], [])
    );
    await renderPage();
    expect(screen.getByText("Checkout on hold")).toBeInTheDocument();
    expect(screen.queryByText("Checkout not finished")).not.toBeInTheDocument();
    expect(screen.getByText(SOON_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", CONTINUE)).not.toBeInTheDocument();
  });

  it("offers Continue checkout while a checkout is open and the plan is purchasable", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ status: "incomplete" })])
    );
    await renderPage();
    expect(screen.getByText("Checkout not finished")).toBeInTheDocument();
    expect(screen.getByRole("button", CONTINUE)).toBeInTheDocument();
    expect(screen.queryByText(SOON_TITLE)).not.toBeInTheDocument();
  });

  it("ignores another app's subscription rows", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ app_key: "events", status: "active" })])
    );
    await renderPage();
    expect(screen.getByText("No subscription yet")).toBeInTheDocument();
  });

  it("shows the free trial end date during a trial, with no paid-plans note", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ trial_end: "2099-12-23T12:00:00Z" })], [])
    );
    await renderPage();
    expect(screen.getByText("Free trial")).toBeInTheDocument();
    expect(screen.getByText(FREE_TRIAL_2099)).toBeInTheDocument();
    expect(screen.queryByText(SOON_TITLE)).not.toBeInTheDocument();
    expect(screen.getByRole("button", MANAGE)).toBeInTheDocument();
    expect(screen.queryByRole("button", START)).not.toBeInTheDocument();
  });

  it("shows an active plan with its renewal day and Manage billing", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(listing([row()]));
    await renderPage();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Renews on 23 December 2026.")).toBeInTheDocument();
    expect(screen.getByRole("button", MANAGE)).toBeInTheDocument();
    expect(screen.getByText(CANCEL_TERMS)).toBeInTheDocument();
    expect(screen.queryByText(SOON_TITLE)).not.toBeInTheDocument();
  });

  it("shows an ending plan with Ends on the day it stops, and Manage billing to reverse it", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ cancel_at_period_end: true })])
    );
    await renderPage();
    expect(screen.getByText("Ending")).toBeInTheDocument();
    expect(screen.getByText(ENDS_ON)).toBeInTheDocument();
    expect(screen.getByRole("button", MANAGE)).toBeInTheDocument();
  });

  it("shows payment overdue for past_due, with Manage billing to fix the card", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ status: "past_due" })])
    );
    await renderPage();
    expect(screen.getByText("Payment overdue")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: SUPPORT_LINK })).toHaveAttribute(
      "href",
      "mailto:support@barrels.gd"
    );
    expect(screen.getByRole("button", MANAGE)).toBeInTheDocument();
    expect(screen.queryByRole("button", START)).not.toBeInTheDocument();
  });

  it("offers no Manage billing once the plan is cancelled", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ status: "canceled" })])
    );
    await renderPage();
    expect(screen.queryByRole("button", MANAGE)).not.toBeInTheDocument();
    expect(screen.queryByText(CANCEL_TERMS)).not.toBeInTheDocument();
  });

  it("offers no Manage billing while checkout is still open", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ status: "incomplete" })])
    );
    await renderPage();
    expect(screen.queryByRole("button", MANAGE)).not.toBeInTheDocument();
    expect(screen.getByRole("button", CONTINUE)).toBeInTheDocument();
  });

  it("offers no Manage billing with no subscription", async () => {
    await renderPage();
    expect(screen.queryByRole("button", MANAGE)).not.toBeInTheDocument();
  });

  it("offers no Manage billing when the status read fails", async () => {
    vi.mocked(listAppSubscriptions).mockRejectedValue(apiError(500));
    await renderPage();
    expect(screen.queryByRole("button", MANAGE)).not.toBeInTheDocument();
  });

  it("shows unpaid with no button", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ status: "unpaid" })])
    );
    await renderPage();
    expect(screen.getByText("Unpaid")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: SUPPORT_LINK })).toHaveAttribute(
      "href",
      "mailto:support@barrels.gd"
    );
    expect(screen.queryByRole("button", PLAN_BUTTON)).not.toBeInTheDocument();
  });

  it("shows cancelled and offers to start again when purchasable", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ status: "canceled" })])
    );
    await renderPage();
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByRole("button", START)).toBeInTheDocument();
  });

  it("shows cancelled with the paid-plans note and no button when not purchasable", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing([row({ status: "canceled" })], [])
    );
    await renderPage();
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByText(SOON_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", PLAN_BUTTON)).not.toBeInTheDocument();
  });

  it("says billing is not switched on yet when the billing read answers 503", async () => {
    vi.mocked(listAppSubscriptions).mockRejectedValue(apiError(503));
    await renderPage();
    expect(
      screen.getByText("Billing is not switched on yet.")
    ).toBeInTheDocument();
    expect(screen.queryByText("No subscription yet")).not.toBeInTheDocument();
    expect(screen.queryByText(SOON_TITLE)).not.toBeInTheDocument();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a refused sign-in for billing and says so, without claiming no plan", async () => {
    const error = apiError(401);
    vi.mocked(listAppSubscriptions).mockRejectedValue(error);
    await renderPage();
    expect(
      screen.getByText("We could not check this sign-in for the plan.")
    ).toBeInTheDocument();
    expect(screen.queryByText("No subscription yet")).not.toBeInTheDocument();
    expect(reportError).toHaveBeenCalledWith(error, "studio");
  });

  it("keeps the price visible when the status read fails", async () => {
    vi.mocked(listAppSubscriptions).mockRejectedValue(apiError(500));
    await renderPage();
    expect(screen.getByText("XCD 20 a month")).toBeInTheDocument();
    expect(
      screen.getByText("The plan is not available right now.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", START)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", CONTINUE)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", MANAGE)).not.toBeInTheDocument();
  });

  it("refuses a member before any billing call, with the plain reason", async () => {
    role("member");
    await renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent(NO_ACCESS);
    expect(listAppSubscriptions).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", START)).not.toBeInTheDocument();
  });

  it("shows a success banner when Stripe returns the person from checkout", async () => {
    await renderPage({ checkout: "success" });
    expect(screen.getByRole("status")).toHaveTextContent(CONFIRMS_PAYMENT);
  });

  it("shows a cancelled banner that says nothing was charged", async () => {
    await renderPage({ checkout: "cancelled" });
    expect(screen.getByRole("status")).toHaveTextContent(NOTHING_CHARGED);
  });

  it("shows no banner for an unknown return value", async () => {
    await renderPage({ checkout: "paid" });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("lists the price, what the base keeps and what Premium adds, from the API", async () => {
    await renderPage();
    expect(screen.getByText("XCD 20 a month")).toBeInTheDocument();
    expect(screen.getByText("XCD 10 a month")).toBeInTheDocument();
    expect(screen.getByText(PREMIUM_PRICE)).toBeInTheDocument();
    const keeps = within(
      screen.getByRole("region", { name: "The base plan keeps" })
    );
    expect(keeps.getByText("Email reminders")).toBeInTheDocument();
    expect(keeps.getByText("Brand colour")).toBeInTheDocument();
    expect(keeps.getByText("Waitlist")).toBeInTheDocument();
    const adds = within(screen.getByRole("region", { name: PREMIUM_ADDS }));
    expect(adds.getByText(TEXT_REMINDERS)).toBeInTheDocument();
    expect(adds.getByText(FULL_BRANDING)).toBeInTheDocument();
    expect(adds.getByText(LOCATIONS)).toBeInTheDocument();
    expect(adds.getByText(MARKETING)).toBeInTheDocument();
    // Nothing that exists today is sold as Premium.
    expect(adds.queryByText(WAITLIST)).not.toBeInTheDocument();
    // None of the four is built yet, so none is offered as working.
    expect(adds.getAllByText(COMING_SOON)).toHaveLength(4);
  });

  it("drops the coming-soon note from a Premium feature the API lists as built", async () => {
    vi.mocked(getBookingsPricing).mockImplementation((choice) =>
      Promise.resolve({
        ...pricing(choice.staffLogins, choice.premium),
        premium_features_available: ["locations"],
      })
    );
    await renderPage();
    const adds = within(screen.getByRole("region", { name: PREMIUM_ADDS }));
    expect(adds.getByText("More than one location")).toBeInTheDocument();
    expect(adds.getAllByText(COMING_SOON)).toHaveLength(3);
  });

  it("quotes the chosen logins and Premium, and keeps them in the form", async () => {
    await renderPage({ logins: "5", premium: "1" });
    expect(getBookingsPricing).toHaveBeenCalledWith({
      premium: true,
      staffLogins: 5,
    });
    const quote = within(screen.getByRole("region", { name: "Your quote" }));
    expect(quote.getByText("4 extra staff logins")).toBeInTheDocument();
    expect(quote.getByText("Total each month").nextSibling).toHaveTextContent(
      "XCD 90"
    );
    expect(screen.getByLabelText(STAFF_LOGINS)).toHaveValue(5);
    expect(screen.getByLabelText("Add Premium")).toBeChecked();
  });

  it("asks for one login and no Premium when the link is bad", async () => {
    await renderPage({ logins: "999", premium: "maybe" });
    expect(getBookingsPricing).toHaveBeenCalledWith({
      premium: false,
      staffLogins: 1,
    });
    expect(screen.getByLabelText(STAFF_LOGINS)).toHaveValue(1);
  });

  it("is a plain GET form, so the quote works with scripts off", async () => {
    await renderPage();
    const form = screen
      .getByRole("button", { name: "Update quote" })
      .closest("form");
    expect(form).toHaveAttribute("method", "get");
    expect(form).toHaveAttribute("action", `/studio/${SLUG}/plan`);
  });

  it("says the prices could not load, quotes nothing and offers no checkout", async () => {
    const error = apiError(500);
    vi.mocked(getBookingsPricing).mockRejectedValue(error);
    await renderPage();
    expect(screen.getByText(PRICES_FAILED)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Your quote" })).toBeNull();
    expect(screen.queryByRole("button", START)).not.toBeInTheDocument();
    expect(reportError).toHaveBeenCalledWith(error, "studio");
  });

  it("offers no checkout for logins or Premium whose Stripe prices are not listed", async () => {
    // Only the base price is listed: three logins would be a 503 at checkout.
    await renderPage({ logins: "3" });
    expect(screen.queryByRole("button", START)).not.toBeInTheDocument();
    expect(
      screen.getByText("This choice is not available yet")
    ).toBeInTheDocument();
    expect(screen.queryByText(SOON_TITLE)).not.toBeInTheDocument();
  });

  it("offers checkout for the choice when every price it needs is listed", async () => {
    vi.mocked(listAppSubscriptions).mockResolvedValue(
      listing(
        [],
        [
          PURCHASABLE,
          "bookings-monthly-extra-login:XCD",
          "bookings-monthly-premium:XCD",
        ]
      )
    );
    await renderPage({ logins: "3", premium: "1" });
    expect(screen.getByRole("button", START)).toBeInTheDocument();
    expect(
      screen.queryByText("This choice is not available yet")
    ).not.toBeInTheDocument();
  });

  it("still offers one login without Premium when only the base is listed", async () => {
    await renderPage({ logins: "1" });
    expect(screen.getByRole("button", START)).toBeInTheDocument();
  });
});
