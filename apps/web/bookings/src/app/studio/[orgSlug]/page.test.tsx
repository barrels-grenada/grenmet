import type { BookingAgenda, BookingAgendaItem } from "@barrelsgd/api-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, ORG_ID, PROVIDER_ID, session } from "@/test/studio";

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(() => Promise.resolve(session)),
}));
vi.mock("@/lib/studio-api", () => ({
  findOrganisation: vi.fn(),
  getAgenda: vi.fn(),
  getBusinessProfile: vi.fn(),
  listProviders: vi.fn(),
}));
vi.mock("@/lib/studio-pending", () => ({
  loadBusinessProfile: (token: string, organisationId: string) =>
    getBusinessProfile(token, organisationId),
  loadPendingRequests: vi.fn(),
}));
vi.mock("@/app/studio/[orgSlug]/bookings/[id]/actions", () => ({
  confirmBookingAction: vi.fn(),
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
  getAgenda,
  getBusinessProfile,
  listProviders,
} from "@/lib/studio-api";
import { loadPendingRequests } from "@/lib/studio-pending";
import TodayPage from "./page";

const RE_0 = /^Friday,? 18 December 2026 · 2 bookings$/u;
const RE_FREE = /Free slot/u;
const RE_UP = /on last week/u;
const RE_1 = /Marlon Bell/u;
const RE_4 = /^Friday,? 18 December 2026 · No bookings$/u;

// Friday 18 December 2026, 07:00 in Grenada (UTC-4, no daylight saving).
const NOW = new Date("2026-12-18T11:00:00Z");
const params = (orgSlug = "sea-salt") => ({
  params: Promise.resolve({ orgSlug }),
});

function booking(
  id: string,
  start: string,
  end: string,
  over: Partial<BookingAgendaItem> = {}
): BookingAgendaItem {
  return {
    id,
    provider_id: PROVIDER_ID,
    service_id: "44444444-4444-4444-8444-444444444444",
    service_name: "Silk press",
    customer_id: "55555555-5555-4555-8555-555555555555",
    customer_name: `Customer ${id}`,
    starts_at: start,
    ends_at: end,
    status: "confirmed",
    source: "online",
    price_minor: 5000,
    deposit_minor: 0,
    payment_kind: "deposit",
    currency: "XCD",
    ...over,
  };
}

function agenda(bookings: BookingAgendaItem[], total?: number): BookingAgenda {
  const byDay = new Map<string, BookingAgendaItem[]>();
  for (const item of bookings) {
    const day = item.starts_at.slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), item]);
  }
  return {
    timezone: "America/Grenada",
    from_date: "2026-12-07",
    to_date: "2026-12-20",
    total: total ?? bookings.length,
    limit: 500,
    offset: 0,
    days: [...byDay].map(([day, list]) => ({ day, bookings: list })),
  };
}

// 09:00 to 09:30 and 11:00 to 12:00 local.
const TODAY_BOOKINGS = [
  booking("a1", "2026-12-18T13:00:00Z", "2026-12-18T13:30:00Z", {
    customer_name: "Andre Marks",
  }),
  booking("a2", "2026-12-18T15:00:00Z", "2026-12-18T16:00:00Z", {
    customer_name: "Joel Thomas",
  }),
];

function owner(role: "owner" | "member" = "owner") {
  vi.mocked(findOrganisation).mockResolvedValue({
    id: ORG_ID,
    name: "Sea Salt Spa",
    slug: "sea-salt",
    role,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  reportError.mockReset();
  owner();
  vi.mocked(getBusinessProfile).mockResolvedValue({
    currency: "XCD",
    publicSlug: "sea-salt-spa",
    timezone: "America/Grenada",
  } as never);
  vi.mocked(getAgenda).mockReset();
  vi.mocked(getAgenda).mockResolvedValue(agenda(TODAY_BOOKINGS));
  vi.mocked(loadPendingRequests).mockReset();
  vi.mocked(loadPendingRequests).mockResolvedValue(agenda([]));
  vi.mocked(listProviders).mockReset();
  vi.mocked(listProviders).mockResolvedValue([
    {
      id: PROVIDER_ID,
      name: "Kemar",
      active: true,
      user_id: null,
      sort_order: 0,
      service_ids: [],
    },
  ]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Today page", () => {
  it("is not found for a slug that cannot be a business", async () => {
    await expect(TodayPage(params("Not A Slug"))).rejects.toThrow(
      "NEXT_NOT_FOUND"
    );
  });

  it("shows today's bookings in time order, never free time", async () => {
    render(await TodayPage(params()));
    expect(
      screen.getByRole("heading", { level: 1, name: "Today" })
    ).toBeVisible();
    expect(screen.getByText(RE_0)).toBeVisible();
    const list = within(
      screen.getByRole("region", { name: "Agenda" })
    ).getByRole("list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.textContent)
    ).toEqual([
      expect.stringContaining("Andre Marks"),
      expect.stringContaining("Joel Thomas"),
    ]);
    // Free time needs the API's slot rules (closures, external calendars);
    // none is offered to staff, so none is drawn and the hours are never read.
    expect(screen.queryByText(RE_FREE)).toBeNull();
  });

  it("asks for this week and the one before it, scoped to the person's organisation", async () => {
    render(await TodayPage(params()));
    expect(getAgenda).toHaveBeenCalledWith("tok", ORG_ID, {
      fromDate: "2026-12-07",
      toDate: "2026-12-20",
      limit: 500,
    });
    expect(loadPendingRequests).toHaveBeenCalledWith(
      "tok",
      ORG_ID,
      "America/Grenada"
    );
  });

  it("shows the week's numbers in words", async () => {
    vi.mocked(getAgenda).mockResolvedValue(
      agenda([
        ...TODAY_BOOKINGS,
        booking("l1", "2026-12-09T14:00:00Z", "2026-12-09T15:00:00Z"),
        booking("n1", "2026-12-15T14:00:00Z", "2026-12-15T15:00:00Z", {
          status: "no_show",
        }),
      ])
    );
    render(await TodayPage(params()));
    const week = screen.getByRole("region", { name: "This week" });
    expect(week).toHaveTextContent("Bookings3");
    expect(week).toHaveTextContent("Up 2 on last week");
    expect(week).toHaveTextContent("No-shows1");
  });

  it("lists bookings waiting to be confirmed first, with Confirm for owners", async () => {
    vi.mocked(loadPendingRequests).mockResolvedValue(
      agenda([
        booking("p1", "2026-12-19T14:00:00Z", "2026-12-19T15:00:00Z", {
          status: "pending",
          customer_name: "Marlon Bell",
        }),
      ])
    );
    render(await TodayPage(params()));
    const card = screen.getByRole("region", {
      name: "1 booking waiting for you",
    });
    expect(within(card).getByRole("link", { name: RE_1 })).toHaveAttribute(
      "href",
      "/studio/sea-salt/bookings/p1"
    );
    expect(
      within(card).getByRole("button", {
        name: "Confirm Marlon Bell's booking",
      })
    ).toBeVisible();
  });

  it("says nothing is waiting instead of raising an alarm", async () => {
    render(await TodayPage(params()));
    expect(screen.getByText("Nothing waiting to be confirmed.")).toBeVisible();
  });

  it("warns that the list may be incomplete when the read was cut off", async () => {
    vi.mocked(getAgenda).mockResolvedValue(agenda(TODAY_BOOKINGS, 900));
    render(await TodayPage(params()));
    expect(screen.getByRole("status")).toHaveTextContent(
      "This list may be missing bookings."
    );
    expect(screen.queryByText(RE_UP)).toBeNull();
  });

  it("is not found for a well-formed slug that is not one of the person's businesses", async () => {
    vi.mocked(findOrganisation).mockResolvedValue(null);
    await expect(TodayPage(params("someone-elses-salon"))).rejects.toThrow(
      "NEXT_NOT_FOUND"
    );
    expect(getAgenda).not.toHaveBeenCalled();
  });

  it("says so, with a way back, when the agenda cannot be read", async () => {
    vi.mocked(getAgenda).mockRejectedValue(apiError(500));
    render(await TodayPage(params()));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Agenda" })).toBeNull();
    expect(screen.queryByRole("region", { name: "This week" })).toBeNull();
  });

  it("says when nothing is booked today", async () => {
    vi.mocked(getAgenda).mockResolvedValue(agenda([]));
    render(await TodayPage(params()));
    expect(screen.getByText(RE_4)).toBeVisible();
  });

  it("shows the failure, not a page, when the business cannot be found out", async () => {
    vi.mocked(findOrganisation).mockRejectedValue(apiError(500));
    render(await TodayPage(params()));
    expect(screen.getByRole("alert")).toBeVisible();
  });
});
