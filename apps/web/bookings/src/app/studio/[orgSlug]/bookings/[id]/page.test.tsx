import type { BookingStudioDetail } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, BOOKING_ID, ORG_ID, session } from "@/test/studio";

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(() => Promise.resolve(session)),
}));
vi.mock("@/lib/studio-api", () => ({
  findOrganisation: vi.fn(),
  getBookingByAddress: vi.fn(),
  getCustomerNoteHistory: vi.fn(),
  getCustomerNotes: vi.fn(),
}));
vi.mock("@/components/studio/customer-notes", () => ({
  CustomerNotes: ({
    record,
  }: {
    record: { staff_notes: string | null } | null;
  }) => (
    <p>
      Client notes card:{" "}
      {record ? (record.staff_notes ?? "none yet") : "could not load"}
    </p>
  ),
}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock("@/components/studio/booking-actions", () => ({
  BookingActions: ({ status }: { status: string }) => (
    <button type="button">Actions for {status}</button>
  ),
}));

vi.mock("@/components/studio/record-deposit", () => ({
  RecordDeposit: ({
    amountLabel,
    depositRoute,
    due,
    takesDeposit,
  }: {
    amountLabel: string;
    depositRoute?: string;
    due: boolean;
    takesDeposit: boolean;
  }) => (
    <button type="button">
      Record deposit {amountLabel} due={String(due)} takes=
      {String(takesDeposit)} route={String(depositRoute)}
    </button>
  ),
}));

vi.mock("@/components/studio/deposit-received", () => ({
  DepositReceived: ({
    amountLabel,
    canMark,
  }: {
    amountLabel: string;
    canMark: boolean;
  }) => (
    <button type="button">
      Business deposit {amountLabel} can-mark={String(canMark)}
    </button>
  ),
}));

import {
  findOrganisation,
  getBookingByAddress,
  getCustomerNoteHistory,
  getCustomerNotes,
} from "@/lib/studio-api";
import StudioBookingPage from "./page";

const RECORD = /Record deposit/u;
const BUSINESS_BUTTON = /Business deposit/u;
const CAN_MARK = /can-mark=true/u;
const CANNOT_MARK = /can-mark=false/u;

const NOTHING_PAID =
  /Nothing has been paid yet\. When you confirm this request/u;
const ACCEPTED_NOTE =
  /You accepted this request\s+and the customer was emailed/u;
const NO_MAIL_CAN_GO = /no mail can go to the customer, so tell them to pay/u;
const NO_MAIL_WENT = /no mail went to the customer, so tell them to pay/u;
const NOT_IN_USE = /Not in use any more\. No mail goes to this address/u;
const props = (id = BOOKING_ID) => ({
  params: Promise.resolve({ id, orgSlug: "sea-salt" }),
});

function detail(
  overrides: Partial<BookingStudioDetail> = {}
): BookingStudioDetail {
  return {
    id: BOOKING_ID,
    status: "confirmed",
    source: "online",
    service_id: "44444444-4444-4444-8444-444444444444",
    service_name: "Deep tissue massage",
    provider_id: "33333333-3333-4333-8333-333333333333",
    provider_name: "Maya",
    customer: {
      id: "55555555-5555-4555-8555-555555555555",
      name: "Ada Lovelace",
      email: "ada@example.com",
      phone: null,
      gets_mail: true,
    },
    starts_at: "2026-10-21T14:00:00Z",
    ends_at: "2026-10-21T15:30:00Z",
    timezone: "America/Grenada",
    price_minor: 15_000,
    deposit_minor: 2500,
    payment_kind: "deposit",
    currency: "XCD",
    notes: "Allergic to lavender",
    cancel_reason: null,
    cancelled_at: null,
    created_at: "2026-10-18T12:00:00Z",
    deposit_intent_id: null,
    deposit_route: "none",
    deposit_captured_minor: 0,
    deposit_refunded_minor: 0,
    balance_at_salon_minor: 0,
    events: [
      {
        from_status: null,
        to_status: "pending_payment",
        actor_user_id: null,
        note: null,
        created_at: "2026-10-18T12:00:00Z",
      },
      {
        from_status: "pending_payment",
        to_status: "confirmed",
        actor_user_id: null,
        note: "Deposit received",
        created_at: "2026-10-18T12:05:00Z",
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  reportError.mockReset();
  vi.mocked(getBookingByAddress).mockReset();
  vi.mocked(getCustomerNotes).mockResolvedValue({
    customer_id: "c0ffee00-0000-4000-8000-000000000001",
    staff_notes: null,
    updated_at: null,
  });
  vi.mocked(getCustomerNoteHistory).mockResolvedValue({
    customer_id: "c0ffee00-0000-4000-8000-000000000001",
    versions: [],
  });
  vi.mocked(findOrganisation).mockResolvedValue({
    id: ORG_ID,
    name: "Sea Salt Spa",
    slug: "sea-salt",
    role: "member",
  });
});

const REFERENCE_ROW = /^Reference /u;

describe("studio booking detail", () => {
  it("shows the customer, notes and timeline, and no action buttons", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(detail());
    render(await StudioBookingPage(props()));
    expect(
      screen.getByRole("heading", { name: "Deep tissue massage" })
    ).toBeInTheDocument();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "ada@example.com" })
    ).toHaveAttribute("href", "mailto:ada@example.com");
    expect(screen.getByText("Phone").nextSibling).toHaveTextContent(
      "Not given"
    );
    expect(screen.getByText("Allergic to lavender")).toBeInTheDocument();
    expect(screen.getByText("Created as Awaiting deposit")).toBeInTheDocument();
    expect(
      screen.getByText("Awaiting deposit to Confirmed")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the short reference staff quote, in the header", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ reference: "SAL-1001" })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByText("Reference SAL-1001")).toBeInTheDocument();
  });

  it("shows no reference for an older booking that has none", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ reference: null })
    );
    render(await StudioBookingPage(props()));
    expect(screen.queryByText(REFERENCE_ROW)).not.toBeInTheDocument();
  });

  it("shows the client notes card with the customer's notes (#2054)", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(detail());
    vi.mocked(getCustomerNotes).mockResolvedValue({
      customer_id: "c0ffee00-0000-4000-8000-000000000001",
      staff_notes: "Latex allergy",
      updated_at: "2026-11-28T12:00:00Z",
    });
    render(await StudioBookingPage(props()));
    expect(
      screen.getByText("Client notes card: Latex allergy")
    ).toBeInTheDocument();
    expect(vi.mocked(getCustomerNotes).mock.calls[0]?.[1]).toBe(ORG_ID);
  });

  it("still shows the booking when the notes cannot be read, and reports it", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(detail());
    vi.mocked(getCustomerNotes).mockRejectedValue(new Error("down"));
    render(await StudioBookingPage(props()));
    expect(
      screen.getByText("Client notes card: could not load")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Deep tissue massage" })
    ).toBeInTheDocument();
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "studio-customer-notes"
    );
  });

  it("does not report an expected 404 on the notes", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(detail());
    vi.mocked(getCustomerNotes).mockRejectedValue(apiError(404));
    render(await StudioBookingPage(props()));
    expect(
      screen.getByText("Client notes card: could not load")
    ).toBeInTheDocument();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("titles a deposit event by what happened, not as a status change", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        events: [
          {
            from_status: "confirmed",
            to_status: "confirmed",
            actor_user_id: null,
            note: "Deposit received by cash",
            created_at: "2026-10-18T12:05:00Z",
          },
          {
            from_status: "confirmed",
            to_status: "confirmed",
            actor_user_id: null,
            note: "Deposit receipt undone",
            created_at: "2026-10-18T12:06:00Z",
          },
        ],
      })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByText("Deposit received")).toBeInTheDocument();
    expect(screen.getByText("By cash")).toBeInTheDocument();
    expect(screen.getByText("Deposit marked not received")).toBeInTheDocument();
    expect(screen.queryByText("Confirmed to Confirmed")).toBeNull();
  });

  it("titles a reschedule Time changed and never shows a raw ISO time", async () => {
    const moved = {
      from_status: "confirmed" as const,
      to_status: "confirmed" as const,
      actor_user_id: null,
      note: "Rescheduled from 2026-10-20T14:00Z by the business",
      created_at: "2026-10-18T12:05:00Z",
    };
    // Two entries with the same time and status: the list keys must not collide.
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ events: [moved, moved] })
    );
    const { container } = render(await StudioBookingPage(props()));
    expect(screen.getAllByText("Time changed")).toHaveLength(2);
    expect(container.textContent).not.toContain("2026-10-20T14:00Z");
    expect(container.textContent).not.toContain("Confirmed to Confirmed");
    expect(
      errors.mock.calls.some((call) => String(call[0]).includes("same key"))
    ).toBe(false);
    errors.mockRestore();
  });

  it("shows the action buttons to an admin and an owner, not a member", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(detail());
    for (const [role, shown] of [
      ["admin", true],
      ["owner", true],
      ["member", false],
    ] as const) {
      vi.mocked(findOrganisation).mockResolvedValue({
        id: ORG_ID,
        name: "Sea Salt Spa",
        slug: "sea-salt",
        role,
      });
      const { unmount } = render(await StudioBookingPage(props()));
      expect(
        screen.queryByRole("button", { name: "Actions for confirmed" }) !== null
      ).toBe(shown);
      unmount();
    }
  });

  it.each([
    [
      "due",
      { deposit_captured_minor: 0, deposit_refunded_minor: 0 },
      "Deposit due",
    ],
    [
      "paid",
      { deposit_captured_minor: 2500, deposit_refunded_minor: 0 },
      "Deposit paid",
    ],
    [
      "refunded",
      { deposit_captured_minor: 2500, deposit_refunded_minor: 2500 },
      "Deposit refunded",
    ],
    ["none", { deposit_minor: 0 }, "No deposit"],
  ])("shows the %s deposit badge", async (_name, fields, label) => {
    vi.mocked(getBookingByAddress).mockResolvedValue(detail(fields));
    render(await StudioBookingPage(props()));
    expect(
      screen.getByText(label, { selector: "[data-slot=badge]" })
    ).toBeInTheDocument();
  });

  it("says Payment instead of Deposit when the booking asked for the full price", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        payment_kind: "payment",
        deposit_captured_minor: 2500,
        deposit_refunded_minor: 2500,
      })
    );
    render(await StudioBookingPage(props()));
    expect(
      screen.getByText("Payment refunded", { selector: "[data-slot=badge]" })
    ).toBeInTheDocument();
    expect(screen.getByText("Payment asked")).toBeInTheDocument();
    expect(screen.getByText("Payment received")).toBeInTheDocument();
    expect(screen.queryByText("Deposit asked")).not.toBeInTheDocument();
    expect(screen.queryByText("Deposit refunded")).not.toBeInTheDocument();
  });

  it("is a 404 for an unknown booking", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(null);
    await expect(StudioBookingPage(props())).rejects.toHaveProperty(
      "message",
      "NEXT_NOT_FOUND"
    );
  });

  it("is a 404 for an address that is neither an id nor a reference, without calling the API", async () => {
    await expect(StudioBookingPage(props("nope"))).rejects.toHaveProperty(
      "message",
      "NEXT_NOT_FOUND"
    );
    expect(getBookingByAddress).not.toHaveBeenCalled();
  });

  it("opens a booking by its short reference, inside the signed-in business (#1952)", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ reference: "SAL-1001" })
    );
    render(await StudioBookingPage(props("SAL-1001")));
    expect(getBookingByAddress).toHaveBeenCalledWith(
      session.accessToken,
      ORG_ID,
      "SAL-1001"
    );
    expect(screen.getByText("Reference SAL-1001")).toBeInTheDocument();
  });

  it("still opens an older address by id", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(detail());
    render(await StudioBookingPage(props()));
    expect(getBookingByAddress).toHaveBeenCalledWith(
      session.accessToken,
      ORG_ID,
      BOOKING_ID
    );
  });

  it("is a 404 for a reference the business does not have", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(null);
    await expect(StudioBookingPage(props("SAL-9999"))).rejects.toHaveProperty(
      "message",
      "NEXT_NOT_FOUND"
    );
  });

  describe("record deposit", () => {
    const asRole = (role: "owner" | "admin" | "member") =>
      vi.mocked(findOrganisation).mockResolvedValue({
        id: ORG_ID,
        name: "Sea Salt Spa",
        slug: "sea-salt",
        role,
      });

    it("is offered to an admin and an owner with the booking's own amount", async () => {
      vi.mocked(getBookingByAddress).mockResolvedValue(detail());
      for (const role of ["admin", "owner"] as const) {
        asRole(role);
        const { unmount } = render(await StudioBookingPage(props()));
        expect(screen.getByRole("button", { name: RECORD })).toHaveTextContent(
          "due=true"
        );
        unmount();
      }
    });

    it("is not offered to a member", async () => {
      asRole("member");
      vi.mocked(getBookingByAddress).mockResolvedValue(detail());
      render(await StudioBookingPage(props()));
      expect(screen.queryByRole("button", { name: RECORD })).toBeNull();
    });

    it.each(["cancelled", "completed", "no_show"] as const)(
      "is not offered for a %s booking",
      async (status) => {
        asRole("admin");
        vi.mocked(getBookingByAddress).mockResolvedValue(detail({ status }));
        render(await StudioBookingPage(props()));
        expect(screen.getByRole("button", { name: RECORD })).toHaveTextContent(
          "takes=false"
        );
      }
    );

    it("is not offered when there is no deposit", async () => {
      asRole("admin");
      vi.mocked(getBookingByAddress).mockResolvedValue(
        detail({ deposit_minor: 0 })
      );
      render(await StudioBookingPage(props()));
      expect(screen.getByRole("button", { name: RECORD })).toHaveTextContent(
        "takes=false"
      );
    });

    it("is told the deposit is not due once it is paid", async () => {
      asRole("admin");
      vi.mocked(getBookingByAddress).mockResolvedValue(
        detail({ deposit_captured_minor: 2500 })
      );
      render(await StudioBookingPage(props()));
      expect(screen.getByRole("button", { name: RECORD })).toHaveTextContent(
        "due=false"
      );
    });
  });

  it("shows an address that is not in use without a link to write to it", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ customer: { ...detail().customer, gets_mail: false } })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "ada@example.com" })
    ).not.toBeInTheDocument();
    expect(screen.getByText(NOT_IN_USE)).toBeInTheDocument();
  });

  describe("Call and WhatsApp", () => {
    const withPhone = (phone: string | null) =>
      detail({
        customer: { ...detail().customer, phone },
      });

    it("offers Call and WhatsApp for a Grenada local number", async () => {
      vi.mocked(getBookingByAddress).mockResolvedValue(withPhone("444 1234"));
      render(await StudioBookingPage(props()));
      expect(screen.getByRole("link", { name: "Call" })).toHaveAttribute(
        "href",
        "tel:4441234"
      );
      const chat = screen.getByRole("link", { name: "WhatsApp" });
      expect(chat).toHaveAttribute("href", "https://wa.me/14734441234");
      expect(chat).toHaveAttribute("target", "_blank");
      expect(chat.getAttribute("rel")).toContain("noopener");
    });

    it("keeps the number out of any query string", async () => {
      vi.mocked(getBookingByAddress).mockResolvedValue(
        withPhone("+1 473 444 1234")
      );
      render(await StudioBookingPage(props()));
      const links = [
        screen.getByRole("link", { name: "Call" }),
        screen.getByRole("link", { name: "WhatsApp" }),
      ];
      for (const link of links) {
        expect(link.getAttribute("href")).not.toContain("?");
      }
    });

    it("offers only Call when the number cannot be made international", async () => {
      vi.mocked(getBookingByAddress).mockResolvedValue(withPhone("4441234567"));
      render(await StudioBookingPage(props()));
      expect(screen.getByRole("link", { name: "Call" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "WhatsApp" })).toBeNull();
    });

    it("offers neither without a phone number", async () => {
      vi.mocked(getBookingByAddress).mockResolvedValue(withPhone(null));
      render(await StudioBookingPage(props()));
      expect(screen.queryByRole("link", { name: "Call" })).toBeNull();
      expect(screen.queryByRole("link", { name: "WhatsApp" })).toBeNull();
    });
  });
});

const NOTICE = /They've booked with you before/u;

describe("returning client notice", () => {
  it("shows to staff on a pending request from a returning client", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ status: "pending", returning_client: true })
    );
    vi.mocked(findOrganisation).mockResolvedValue({
      id: ORG_ID,
      name: "Sea Salt Spa",
      slug: "sea-salt",
      role: "owner",
    });
    render(await StudioBookingPage(props()));
    expect(screen.getByText(NOTICE)).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Returning client" })
    ).toBeVisible();
  });

  it("is not shown to a member", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ status: "pending", returning_client: true })
    );
    render(await StudioBookingPage(props()));
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("is not shown once the request is confirmed", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ status: "confirmed", returning_client: true })
    );
    vi.mocked(findOrganisation).mockResolvedValue({
      id: ORG_ID,
      name: "Sea Salt Spa",
      slug: "sea-salt",
      role: "owner",
    });
    render(await StudioBookingPage(props()));
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

const PAYMENT_DUE = /Payment due/u;
const DEPOSIT_DUE = /Deposit due/u;

describe("cancelled booking with a captured deposit", () => {
  it("shows the deposit as paid, not as cancelled", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        status: "cancelled",
        deposit_minor: 2500,
        deposit_captured_minor: 2500,
      })
    );
    vi.mocked(findOrganisation).mockResolvedValue({
      id: ORG_ID,
      name: "Sea Salt Spa",
      slug: "sea-salt",
      role: "owner",
    });
    render(await StudioBookingPage(props()));
    expect(screen.getByText("Deposit paid")).toBeVisible();
    expect(screen.queryByText("Payment cancelled")).toBeNull();
    expect(screen.queryByText("Deposit cancelled")).toBeNull();
  });
});

describe("cancelled booking with an unpaid payment (#1849)", () => {
  it("says Deposit cancelled for a deposit booking", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        status: "cancelled",
        deposit_minor: 2500,
        deposit_captured_minor: 0,
      })
    );
    vi.mocked(findOrganisation).mockResolvedValue({
      id: ORG_ID,
      name: "Sea Salt Spa",
      slug: "sea-salt",
      role: "owner",
    });
    render(await StudioBookingPage(props()));
    expect(screen.getByText("Deposit cancelled")).toBeVisible();
  });

  it("shows Payment cancelled and no due badge or record prompt", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        status: "cancelled",
        payment_kind: "payment",
        deposit_minor: 2500,
        deposit_captured_minor: 0,
      })
    );
    vi.mocked(findOrganisation).mockResolvedValue({
      id: ORG_ID,
      name: "Sea Salt Spa",
      slug: "sea-salt",
      role: "owner",
    });
    render(await StudioBookingPage(props()));
    expect(screen.getByText("Payment cancelled")).toBeVisible();
    expect(screen.queryByText(PAYMENT_DUE)).toBeNull();
    expect(screen.queryByText(DEPOSIT_DUE)).toBeNull();
    expect(screen.getByRole("button", { name: RECORD })).toHaveTextContent(
      "due=false"
    );
  });
});

describe("deposit paid to the business (#1869)", () => {
  const TO_BUSINESS = { deposit_minor: 0, deposit_to_business_minor: 5300 };

  function asRole(role: "admin" | "member") {
    vi.mocked(findOrganisation).mockResolvedValue({
      id: ORG_ID,
      name: "Sea Salt Spa",
      slug: "sea-salt",
      role,
    });
  }

  it("offers marking it received to an admin on an open booking, not Record deposit", async () => {
    asRole("admin");
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ ...TO_BUSINESS, status: "pending" })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByRole("button", { name: CAN_MARK })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RECORD })).toBeNull();
    expect(screen.getByText("Deposit due")).toBeInTheDocument();
  });

  it("shows the amount to the business in the price card, not Deposit asked None", async () => {
    asRole("admin");
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ ...TO_BUSINESS, status: "confirmed" })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByText("To the business").nextSibling).toHaveTextContent(
      "EC$53"
    );
    expect(screen.queryByText("Deposit asked")).toBeNull();
  });

  it("shows received once marked, and no mark action for it", async () => {
    asRole("admin");
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        ...TO_BUSINESS,
        deposit_received_at: "2026-10-20T12:00:00Z",
        deposit_received_method: "cash",
        status: "confirmed",
      })
    );
    render(await StudioBookingPage(props()));
    // The badge; the timeline's own note also reads "Deposit received".
    expect(
      screen.getByText("Deposit received", { selector: "span" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: CANNOT_MARK })
    ).toBeInTheDocument();
  });

  it("says Deposit cancelled and never due on a cancelled booking", async () => {
    asRole("admin");
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ ...TO_BUSINESS, status: "cancelled" })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByText("Deposit cancelled")).toBeInTheDocument();
    expect(screen.queryByText("Deposit due")).toBeNull();
    expect(
      screen.getByRole("button", { name: CANNOT_MARK })
    ).toBeInTheDocument();
  });

  it("is not offered to a member", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ ...TO_BUSINESS, status: "pending" })
    );
    render(await StudioBookingPage(props()));
    expect(screen.queryByRole("button", { name: BUSINESS_BUTTON })).toBeNull();
  });

  it("keeps Record deposit for an online deposit and hides the business one", async () => {
    asRole("admin");
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ deposit_to_business_minor: 0, status: "pending" })
    );
    render(await StudioBookingPage(props()));
    expect(screen.queryByRole("button", { name: BUSINESS_BUTTON })).toBeNull();
    expect(screen.getByRole("button", { name: RECORD })).toBeInTheDocument();
  });

  it("passes the booking's deposit route to Record deposit", async () => {
    asRole("admin");
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ deposit_route: "payment_link", status: "pending_payment" })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByRole("button", { name: RECORD })).toHaveTextContent(
      "route=payment_link"
    );
  });
});

describe("request paid after acceptance", () => {
  it("says nothing is paid yet while the request needs confirming", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ status: "pending", pay_after_acceptance: true, events: [] })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByText(NOTHING_PAID)).toBeVisible();
    expect(screen.queryByText("Accepted, awaiting payment")).toBeNull();
  });

  it("shows Accepted, awaiting payment once the business accepted", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        status: "pending_payment",
        pay_after_acceptance: true,
        accepted_at: "2026-10-19T12:00:00Z",
        events: [],
      })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByText("Accepted, awaiting payment")).toBeVisible();
    expect(screen.getByText(ACCEPTED_NOTE)).toBeVisible();
    expect(screen.queryByText(NOTHING_PAID)).toBeNull();
  });

  it.each([
    ["pending", null, NO_MAIL_CAN_GO],
    ["pending_payment", "2026-10-19T12:00:00Z", NO_MAIL_WENT],
  ] as const)(
    "tells staff to ask for the payment when no mail reaches them (%s)",
    async (status, accepted_at, words) => {
      vi.mocked(getBookingByAddress).mockResolvedValue(
        detail({
          accepted_at,
          customer: { ...detail().customer, gets_mail: false },
          events: [],
          pay_after_acceptance: true,
          status,
        })
      );
      render(await StudioBookingPage(props()));
      expect(screen.getByText(words)).toBeVisible();
    }
  );

  it("says neither for a payment taken at booking", async () => {
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({ status: "pending_payment", events: [] })
    );
    render(await StudioBookingPage(props()));
    expect(screen.queryByText("Accepted, awaiting payment")).toBeNull();
    expect(screen.queryByText(NOTHING_PAID)).toBeNull();
    expect(screen.getByText("Awaiting deposit")).toBeVisible();
  });
});

describe("record a WiPay refund", () => {
  const WIPAY_HEADING = "Record a WiPay refund";
  const WIPAY_INTENT = "44444444-4444-4444-8444-444444444444";
  function asAdmin() {
    vi.mocked(findOrganisation).mockResolvedValue({
      id: ORG_ID,
      name: "Sea Salt Spa",
      slug: "sea-salt",
      role: "admin",
    });
  }

  it("offers it for a WiPay deposit with money left to refund", async () => {
    asAdmin();
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        deposit_captured_minor: 5300,
        deposit_intent_id: WIPAY_INTENT,
        deposit_provider: "wipay",
        deposit_refunded_minor: 1000,
      })
    );
    render(await StudioBookingPage(props()));
    expect(screen.getByRole("heading", { name: WIPAY_HEADING })).toBeVisible();
  });

  it("is not offered for a Stripe or a manually recorded deposit", async () => {
    asAdmin();
    for (const provider of ["stripe", "manual", null]) {
      vi.mocked(getBookingByAddress).mockResolvedValue(
        detail({
          deposit_captured_minor: 5300,
          deposit_intent_id: WIPAY_INTENT,
          deposit_provider: provider,
          deposit_refunded_minor: 0,
        })
      );
      const { unmount } = render(await StudioBookingPage(props()));
      expect(screen.queryByRole("heading", { name: WIPAY_HEADING })).toBeNull();
      unmount();
    }
  });

  it("is not offered once the whole deposit is refunded", async () => {
    asAdmin();
    vi.mocked(getBookingByAddress).mockResolvedValue(
      detail({
        deposit_captured_minor: 5300,
        deposit_intent_id: WIPAY_INTENT,
        deposit_provider: "wipay",
        deposit_refunded_minor: 5300,
      })
    );
    render(await StudioBookingPage(props()));
    expect(screen.queryByRole("heading", { name: WIPAY_HEADING })).toBeNull();
  });
});
