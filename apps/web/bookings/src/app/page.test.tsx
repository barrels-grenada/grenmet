import type { BookingPublicBusinessPage } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSignupStatus } from "@/lib/business-signup";
import { getPublicBusinesses } from "@/lib/public-businesses";
import HomePage from "./page";

const NO_LISTING = /No businesses listed yet/u;
const TIDE_NAME = /^Tide Barbers/u;
const CANNOT_LOAD = /cannot be loaded/u;
const FREE_30_DAYS = /Free for 30 days\./u;

vi.mock("@/env", () => ({
  env: { NEXT_PUBLIC_SITE_URL: "https://bookings.example.test" },
}));
vi.mock("@/lib/public-businesses", () => ({ getPublicBusinesses: vi.fn() }));
vi.mock("@/lib/business-signup", () => ({
  getSignupStatus: vi.fn(() =>
    Promise.resolve({ enabled: false, trialDays: 30 })
  ),
}));
// The account control reads the session (an async server component); it has
// its own test, so the home page test stands in a signed-out link.
vi.mock("@/components/account-control", () => ({
  AccountControl: () => <a href="/signin?returnTo=%2F">Sign in</a>,
}));

const EMPTY: BookingPublicBusinessPage = {
  items: [],
  page: 1,
  has_more: false,
  categories: [],
  types_available: [],
};

async function renderHome(params: Record<string, string> = {}) {
  return render(await HomePage({ searchParams: Promise.resolve(params) }));
}

describe("bookings home page", () => {
  it("offers Start your business while self sign-up is on (#2048)", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue(EMPTY);
    vi.mocked(getSignupStatus).mockResolvedValueOnce({
      enabled: true,
      trialDays: 30,
    });
    await renderHome();

    expect(
      screen
        .getByRole("link", { name: "Start your business" })
        .getAttribute("href")
    ).toBe("/studio/signup");
    expect(screen.getByText(FREE_30_DAYS)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open the studio" })).toBeNull();
  });

  beforeEach(() => {
    vi.mocked(getPublicBusinesses).mockReset();
  });

  it("says no business is listed yet, and keeps the business link", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue(EMPTY);
    await renderHome();

    expect(screen.getByText(NO_LISTING)).toBeTruthy();
    expect(
      screen
        .getAllByRole("link", { name: "For businesses" })
        .every((link) => link.getAttribute("href") === "/studio")
    ).toBe(true);
    expect(
      screen.getByRole("link", { name: "Open the studio" }).getAttribute("href")
    ).toBe("/studio");
  });

  it("lists the businesses that opted in", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue({
      ...EMPTY,
      items: [
        {
          slug: "tide-barbers",
          name: "Tide Barbers",
          category: "Barbers",
          short_description: null,
          city: "Gouyave",
          brand_color: null,
          logo_url: null,
          cover_url: null,
          business_type: null,
        },
      ],
      categories: ["Barbers"],
    });
    await renderHome();

    expect(
      screen.getByRole("link", { name: TIDE_NAME }).getAttribute("href")
    ).toBe("/tide-barbers");
    expect(screen.queryByText(NO_LISTING)).toBeNull();
  });

  it("passes the search and the category from the address to the list", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue(EMPTY);
    await renderHome({ q: " fade ", category: "Barbers", page: "3" });

    expect(getPublicBusinesses).toHaveBeenCalledWith({
      q: "fade",
      category: "Barbers",
      type: undefined,
      page: 3,
    });
  });

  it("still renders when the list cannot be loaded", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue(null);
    await renderHome();

    expect(screen.getByRole("alert").textContent).toMatch(CANNOT_LOAD);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Book any appointment in Grenada",
      })
    ).toBeTruthy();
  });

  it("leaves the Types of business link out of both navs when there are no types", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue(EMPTY);
    await renderHome();

    for (const name of ["Main", "Quick links"]) {
      const nav = screen.getByRole("navigation", { name });
      expect(
        within(nav).queryByRole("link", { name: "Types of business" })
      ).toBeNull();
      expect(within(nav).getByRole("link", { name: "Home" })).toBeTruthy();
      expect(
        within(nav).getByRole("link", { name: "For businesses" })
      ).toBeTruthy();
    }
  });

  it("marks Home as the current page in the rail and the bottom bar, icons named by label", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue({
      ...EMPTY,
      types_available: ["hair"],
    });
    await renderHome();

    const rail = screen.getByRole("navigation", { name: "Main" });
    const bottom = screen.getByRole("navigation", { name: "Quick links" });
    expect(rail.getAttribute("class")).toContain("hidden");
    expect(rail.getAttribute("class")).toContain("md:flex");
    expect(bottom.getAttribute("class")).toContain("md:hidden");
    for (const nav of [rail, bottom]) {
      const home = within(nav).getByRole("link", { name: "Home" });
      expect(home.getAttribute("href")).toBe("/");
      expect(home.getAttribute("aria-current")).toBe("page");
      expect(
        within(nav)
          .getByRole("link", { name: "Types of business" })
          .getAttribute("href")
      ).toBe("/#types");
      expect(
        within(nav)
          .getByRole("link", { name: "For businesses" })
          .getAttribute("href")
      ).toBe("/studio");
    }
    expect(bottom.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(3);
    // Home and the account control live in the shared header, once.
    expect(
      within(screen.getByRole("banner")).getByRole("link", {
        name: "Bookings, from Barrels",
      })
    ).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Sign in" })).toHaveLength(1);
    expect(within(bottom).queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("has one h1, the hero's Find a business link and the line under the hero", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue(EMPTY);
    const { container } = await renderHome();

    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(
      container
        .querySelector("h1")
        ?.compareDocumentPosition(container.querySelector("h2") as Node)
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      screen.getByRole("link", { name: "Find a business" }).getAttribute("href")
    ).toBe("#businesses");
    expect(
      screen.getByText(
        "Pick a business below, or open the booking page the business sent you."
      )
    ).toBeTruthy();
  });

  it("gives the hero its entrance and drifting shapes, hidden from assistive tech", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue(EMPTY);
    const { container } = await renderHome();

    expect(
      container.querySelector("h1")?.closest("section")?.className
    ).toContain("enter");
    for (const shape of [".drift-a", ".drift-b"]) {
      const node = container.querySelector(shape);
      expect(node?.getAttribute("aria-hidden")).toBe("true");
      expect(node?.getAttribute("class")).toContain("pointer-events-none");
    }
  });
});
