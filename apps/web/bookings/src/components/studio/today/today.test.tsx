import type { BookingAgenda, BookingAgendaItem } from "@barrelsgd/api-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const confirmBookingAction = vi.hoisted(() => vi.fn());
vi.mock("@/app/studio/[orgSlug]/bookings/[id]/actions", () => ({
  confirmBookingAction,
}));

import { ConfirmInline } from "./confirm-inline";
import { TodayAgenda } from "./today-agenda";
import { WAITING_SHOWN, WaitingCard } from "./waiting-card";
import { WeekNumbers } from "./week-numbers";

const RE_0 = /Confirm Tia/u;
const RE_1 = /Customer b1/u;
const RE_2 = /on last week/u;

afterEach(() => {
  cleanup();
  confirmBookingAction.mockReset();
});

function item(id: string): BookingAgendaItem {
  return {
    id,
    provider_id: "33333333-3333-4333-8333-333333333333",
    service_id: "44444444-4444-4444-8444-444444444444",
    service_name: "Kids cut",
    customer_id: "55555555-5555-4555-8555-555555555555",
    customer_name: `Customer ${id}`,
    starts_at: "2026-12-19T14:00:00Z",
    ends_at: "2026-12-19T14:30:00Z",
    status: "pending",
    price_minor: 3000,
    currency: "XCD",
    deposit_minor: 0,
    payment_kind: "deposit",
    source: "online",
  };
}

function pending(items: BookingAgendaItem[], total = items.length) {
  return {
    ok: true as const,
    value: {
      timezone: "America/Grenada",
      from_date: "2026-12-04",
      to_date: "2027-02-01",
      total,
      limit: 100,
      offset: 0,
      days: items.length ? [{ day: "2026-12-19", bookings: items }] : [],
    } satisfies BookingAgenda,
  };
}

describe("ConfirmInline", () => {
  it("confirms through the booking action and says what happened", async () => {
    confirmBookingAction.mockResolvedValue({
      status: "success",
      message: "Booking confirmed.",
    });
    render(<ConfirmInline bookingId="b1" customer="Tia" orgSlug="sea-salt" />);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm Tia's booking" })
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Booking confirmed."
    );
    expect(confirmBookingAction).toHaveBeenCalledWith("sea-salt", "b1");
  });

  it("shows a refusal as an alert with the next step", async () => {
    confirmBookingAction.mockResolvedValue({
      status: "error",
      kind: "conflict",
      message: "Too close to the start.",
      nextStep: "Cancel the request.",
    });
    render(<ConfirmInline bookingId="b1" customer="Tia" orgSlug="sea-salt" />);
    fireEvent.click(screen.getByRole("button", { name: RE_0 }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Too close to the start. Cancel the request."
      )
    );
  });
});

describe("WaitingCard", () => {
  it("shows at most a handful and links the rest to the agenda", () => {
    const many = Array.from({ length: WAITING_SHOWN + 2 }, (_, i) =>
      item(`b${i}`)
    );
    render(
      <WaitingCard canManage orgSlug="sea-salt" pending={pending(many)} />
    );
    expect(screen.getAllByRole("button")).toHaveLength(WAITING_SHOWN);
    expect(
      screen.getByRole("link", { name: "See all 7 on the agenda" })
    ).toHaveAttribute("href", "/studio/sea-salt/agenda");
  });

  it("offers no Confirm to a member, only the booking link", () => {
    render(
      <WaitingCard
        canManage={false}
        orgSlug="sea-salt"
        pending={pending([item("b1")])}
      />
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: RE_1 })).toBeVisible();
  });

  it("says why when the list could not be read", () => {
    render(
      <WaitingCard
        canManage
        orgSlug="sea-salt"
        pending={{
          ok: false,
          failure: {
            kind: "unavailable",
            message: "Bookings could not be loaded.",
            nextStep: "Try again in a minute.",
          },
        }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Bookings could not be loaded."
    );
  });
});

describe("TodayAgenda", () => {
  it("says nothing is booked when the day is empty", () => {
    render(
      <TodayAgenda entries={[]} orgSlug="sea-salt" timezone="America/Grenada" />
    );
    expect(screen.getByText("Nothing booked today.")).toBeVisible();
  });
});

describe("WeekNumbers", () => {
  it("leaves the comparison out when there is none", () => {
    render(
      <WeekNumbers
        numbers={{ comingUp: 2, comparison: null, noShows: 0, total: 5 }}
      />
    );
    expect(screen.getByText("Still to come")).toBeVisible();
    expect(screen.queryByText(RE_2)).toBeNull();
  });
});
