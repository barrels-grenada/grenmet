// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const listMyOrganisations = vi.hoisted(() => vi.fn());
const getDashboard = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NOT_FOUND");
  })
);

vi.mock("next/navigation", () => ({ notFound }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn().mockResolvedValue({ accessToken: "access" }),
}));
vi.mock("@/lib/account-organisations", () => ({ listMyOrganisations }));
vi.mock("@/lib/org-analytics", () => ({ getDashboard }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("./actions", () => ({ setDashboardSwitchAction: vi.fn() }));
vi.mock("@/components/account-page", () => ({
  AccountPage: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));

import Page from "./page";

const BOOKINGS_CONFIRMED = /Bookings confirmed/u;
const ASK_AN_OWNER = /An owner of this organisation switches/u;
const ONE_HIDDEN_DAY = /1 day with fewer than 5/u;
const OTHER_ROW = /other/iu;
const NO_COUNTS = /No counts for these days yet/u;

function membership(role: string) {
  return {
    joined_at: "2026-10-18T10:00:00Z",
    membership_id: "mem_1",
    organisation: {
      id: "org_1",
      kind: "business",
      name: "Spice Isle Tours",
      slug: "spice-isle-tours",
      status: "active",
      verified_at: null,
    },
    role,
    status: "active",
  };
}

function apiError(status: number, detail = "") {
  return Object.assign(new Error(`status ${status}`), {
    data: { detail },
    status,
  });
}

async function show(
  searchParams: Record<string, string> = {},
  organisationId = "org_1"
) {
  render(
    await Page({
      params: Promise.resolve({ organisationId }),
      searchParams: Promise.resolve(searchParams),
    })
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const DASHBOARD = {
  end: "2026-12-15",
  events: [
    {
      app: "bookings",
      days: [
        { count: 12, day: "2026-12-10" },
        { count: 8, day: "2026-12-11" },
      ],
      dimension_name: "",
      dimension_value: "",
      event: "booking_confirmed",
      total: 20,
    },
  ],
  small_count_threshold: 5,
  start: "2026-11-16",
};

describe("organisation analytics page", () => {
  it("shows totals, the range links and the CSV link to an owner", async () => {
    listMyOrganisations.mockResolvedValue([membership("owner")]);
    getDashboard.mockResolvedValue(DASHBOARD);
    await show({ days: "7" });
    expect(screen.getByRole("row", { name: BOOKINGS_CONFIRMED })).toBeTruthy();
    expect(screen.getByText("20")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Download as CSV" }).getAttribute("href")
    ).toBe("/api/organisations/org_1/analytics/export?days=7");
    expect(
      screen.getByRole("link", { name: "30 days" }).getAttribute("href")
    ).toBe("/organisations/org_1/analytics?days=30");
    expect(
      screen.getByRole("button", { name: "Switch the dashboard off" })
    ).toBeTruthy();
    const range = getDashboard.mock.calls[0]?.[2];
    expect((range?.end ?? "") >= (range?.start ?? "x")).toBe(true);
  });

  it("offers the owner a switch when the dashboard is off, with no data call result", async () => {
    listMyOrganisations.mockResolvedValue([membership("owner")]);
    getDashboard.mockRejectedValue(
      apiError(403, "Organisation is not entitled")
    );
    await show();
    expect(
      screen.getByRole("button", { name: "Switch the dashboard on" })
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("tells an admin to ask an owner when the dashboard is off", async () => {
    listMyOrganisations.mockResolvedValue([membership("admin")]);
    getDashboard.mockRejectedValue(
      apiError(403, "Organisation is not entitled")
    );
    await show();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(ASK_AN_OWNER)).toBeTruthy();
  });

  it("never calls the API for a plain member", async () => {
    listMyOrganisations.mockResolvedValue([membership("member")]);
    await show();
    expect(getDashboard).not.toHaveBeenCalled();
    expect(screen.getByText("Owners and admins only")).toBeTruthy();
  });

  it("leaves a withheld day out and says so", async () => {
    listMyOrganisations.mockResolvedValue([membership("owner")]);
    getDashboard.mockResolvedValue({
      ...DASHBOARD,
      events: [
        {
          ...DASHBOARD.events[0],
          days: [
            { count: 12, day: "2026-12-10" },
            { count: null, day: "2026-12-11" },
          ],
          total: 12,
        },
      ],
    });
    await show();
    expect(screen.getByText(ONE_HIDDEN_DAY)).toBeTruthy();
    expect(screen.queryByText(OTHER_ROW)).toBeNull();
  });

  it("explains an empty range and an outage without throwing", async () => {
    listMyOrganisations.mockResolvedValue([membership("owner")]);
    getDashboard.mockResolvedValue({ ...DASHBOARD, events: [] });
    await show();
    expect(screen.getByText(NO_COUNTS)).toBeTruthy();
    cleanup();
    getDashboard.mockRejectedValue(apiError(500));
    await show();
    expect(screen.getByText("Analytics isn't available")).toBeTruthy();
    expect(reportError).toHaveBeenCalled();
  });

  it("is a 404 for an organisation you are not in or a malformed id", async () => {
    listMyOrganisations.mockResolvedValue([membership("owner")]);
    await expect(show({}, "org_other")).rejects.toThrow("NOT_FOUND");
    await expect(show({}, "../x")).rejects.toThrow("NOT_FOUND");
  });
});
