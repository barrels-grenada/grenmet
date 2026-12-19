import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import BusinessLayout from "../app/[slug]/layout";
import { BookingsHeader } from "./bookings-header";

const ACCOUNT_MENU = /Account menu/u;
const THEME_SWITCH = /theme|dark/iu;
const APPS_BUTTON = { name: "Barrels apps" };
const LOGO_LINK = { name: "Bookings, from Barrels" };

const state = vi.hoisted(() => ({ signedIn: false }));

vi.mock("@/env", () => ({
  env: { ACCOUNT_APP_URL: "https://account.example.test" },
}));
// The real control reads the session (an async Server Component) and has its
// own test (account-control.test.tsx); here it stands in for each state.
vi.mock("@/components/account-control", () => ({
  AccountControl: ({ returnTo = "/" }: { returnTo?: string }) =>
    state.signedIn ? (
      <button aria-label="Account menu for Ada Lovelace" type="button" />
    ) : (
      <a href={`/auth/start?returnTo=${encodeURIComponent(returnTo)}`}>
        Sign in
      </a>
    ),
}));

describe("bookings shared header", () => {
  it("is the banner landmark named for the app, linking home", () => {
    state.signedIn = false;
    render(<BookingsHeader />);
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("link", LOGO_LINK)).toHaveAttribute(
      "href",
      "/"
    );
    expect(within(banner).getByText("from Barrels")).toBeInTheDocument();
  });

  it("offers Sign in to a signed-out visitor, returning to the page", () => {
    state.signedIn = false;
    render(<BookingsHeader returnTo="/sea-salt-spa" />);
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/auth/start?returnTo=%2Fsea-salt-spa"
    );
    expect(screen.queryByRole("button", { name: ACCOUNT_MENU })).toBeNull();
  });

  it("offers the account menu, not Sign in, once signed in", () => {
    state.signedIn = true;
    render(<BookingsHeader />);
    expect(
      screen.getByRole("button", { name: "Account menu for Ada Lovelace" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("has the app grid and no theme switch (the pages are light only)", () => {
    state.signedIn = false;
    render(<BookingsHeader />);
    expect(screen.getByRole("button", APPS_BUTTON)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: THEME_SWITCH })).toBeNull();
  });

  it("is reachable by keyboard: native link and buttons in reading order, none removed from the tab order", () => {
    state.signedIn = false;
    render(<BookingsHeader />);
    const stops = Array.from(
      screen.getByRole("banner").querySelectorAll("a, button")
    );
    expect(
      stops.map((el) => el.getAttribute("aria-label") ?? el.textContent)
    ).toEqual(["Bookings, from Barrels", "Barrels apps", "Sign in"]);
    for (const el of stops) {
      expect(el.getAttribute("tabindex")).not.toBe("-1");
    }
  });
});

describe("business page layout", () => {
  it("draws the header above the main landmark and signs back in to the business", async () => {
    state.signedIn = false;
    render(
      await BusinessLayout({
        children: <p>Booking flow</p>,
        params: Promise.resolve({ slug: "sea-salt-spa" }),
      })
    );
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent("Booking flow");
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/auth/start?returnTo=%2Fsea-salt-spa"
    );
  });
});
