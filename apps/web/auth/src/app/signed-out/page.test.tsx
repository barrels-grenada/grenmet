// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const exchangeSessionForAccessToken = vi.hoisted(() => vi.fn());
class FakeAuthApiError extends Error {
  status: number;
  constructor(status: number) {
    super("api");
    this.status = status;
  }
}
vi.mock("next/cache", () => ({ unstable_noStore: () => undefined }));
vi.mock("@/lib/session", () => ({
  exchangeSessionForAccessToken,
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
  readSessionCookie,
}));
const fetchAppLabel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/handoff", () => ({ fetchAppLabel }));
vi.mock("@/app/actions", () => ({
  signOutAction: vi.fn(),
  signOutThisDeviceAction: vi.fn(),
}));
vi.mock("@/lib/app-links", () => ({
  getAppHrefs: () => ({
    admin: "https://admin.example.test",
    "barrels-admin": "https://console.example.test",
    events: "https://events.example.test",
  }),
}));
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  AuthHeading: ({
    title,
    children,
  }: {
    title: string;
    children?: React.ReactNode;
  }) => (
    <>
      <h1>{title}</h1>
      <p>{children}</p>
    </>
  ),
}));

import SignedOutPage from "./page";

async function show(params: Record<string, string>) {
  render(await SignedOutPage({ searchParams: Promise.resolve(params) }));
}

afterEach(() => vi.clearAllMocks());
beforeEach(() => {
  exchangeSessionForAccessToken.mockResolvedValue({});
});

const NOTHING_SIGNED_IN = /Nothing on this device/u;
// A claim that every app is closed; the "choose Sign out of all apps" hint is fine.
const ALL_APPS = /(?<!Sign out of )all apps/u;
const NOT_ENDED = /ended your Barrels sessions/u;
const MAY_STILL_BE_SIGNED_IN = /may still be signed in/u;
const CHOOSE_SIGN_OUT_ALL = /choose Sign out of all apps/u;
const MAY_STILL_SHOW = /may still show your name/u;
const STAYS_SIGNED_IN = /stay signed in until you sign out of them/u;
const OTHER_DEVICES = /your other devices are still signed in/u;
const EVERYWHERE = /ended your Barrels sessions everywhere/u;
const SIGNED_OUT_OF = /^You signed out of /u;

describe("/signed-out", () => {
  it("says which app was left and offers to sign out everywhere", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "gaa-admin" });
    expect(
      screen.getByRole("heading", { name: "You signed out of GMS Admin" })
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Sign in to GMS Admin again" })
    ).toHaveProperty("href", "https://admin.example.test/");
    expect(
      screen.getByRole("button", { name: "Sign out of all apps" })
    ).toBeTruthy();
    expect(
      document.querySelector<HTMLInputElement>('input[name="returnTo"]')?.value
    ).toBe("/signed-out?all=1");
  });

  it("names the Barrels staff console and links back to it", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "barrels-admin" });
    expect(
      screen.getByRole("link", { name: "Sign in to Barrels admin again" })
    ).toHaveProperty("href", "https://console.example.test/");
  });

  it("does not link to an app it does not know", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "https://evil.example" });
    expect(
      screen.getByRole("heading", { name: "You signed out of this app" })
    ).toBeTruthy();
    expect(screen.queryByText("Sign in to this app again")).toBeNull();
    expect(document.querySelector('a[href*="evil"]')).toBeNull();
  });

  it("confirms a full sign-out without promising every app is closed", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ all: "1", app: "events" });
    expect(
      screen.getByRole("heading", {
        name: "You're signed out of your Barrels account",
      })
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: ALL_APPS })).toBeNull();
    expect(screen.queryByText(NOTHING_SIGNED_IN)).toBeNull();
    expect(screen.getByText(MAY_STILL_SHOW)).toBeTruthy();
    expect(screen.getByText(EVERYWHERE)).toBeTruthy();
    expect(screen.queryByText(STAYS_SIGNED_IN)).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("does not say everything is signed out when all=1 but the account session is live", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ all: "1", app: "account" });
    expect(screen.queryByRole("heading", { name: ALL_APPS })).toBeNull();
    expect(screen.queryByText(NOTHING_SIGNED_IN)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sign out of all apps" })
    ).toBeTruthy();
  });

  it("does not say all apps when one app was left and the account session is gone", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ app: "events" });
    expect(screen.queryByText(ALL_APPS)).toBeNull();
    expect(screen.getByRole("heading", { name: SIGNED_OUT_OF })).toBeTruthy();
  });

  it("says only 'signed out' when no app is named and nothing is signed in", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({});
    expect(
      screen.getByRole("heading", { name: "You're signed out" })
    ).toBeTruthy();
    // The landing after an all-apps sign-out that did not reach the API.
    expect(screen.queryByText(NOT_ENDED)).toBeNull();
    expect(screen.getByText(MAY_STILL_BE_SIGNED_IN)).toBeTruthy();
    expect(screen.getByText(CHOOSE_SIGN_OUT_ALL)).toBeTruthy();
  });

  it("sizes every button and link to at least 44 px", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "gaa-admin" });
    const controls = [
      ...document.querySelectorAll("a, button"),
    ] as HTMLElement[];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      expect(control.className).toContain("min-h-11");
    }
  });

  it("does not claim you are still signed in when the cookie's session was revoked", async () => {
    readSessionCookie.mockResolvedValue("revoked-session");
    exchangeSessionForAccessToken.mockImplementation(() => {
      throw new FakeAuthApiError(401);
    });
    await show({ app: "gaa-admin" });
    expect(screen.queryByText(ALL_APPS)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the this-phone landing (done=phone)", () => {
  it("says what ended and what did not, and never claims everywhere", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ done: "phone" });
    expect(
      screen.getByRole("heading", {
        name: "You're signed out of Barrels on this phone",
      })
    ).toBeTruthy();
    expect(screen.getByText(STAYS_SIGNED_IN)).toBeTruthy();
    expect(screen.getByText(OTHER_DEVICES)).toBeTruthy();
    expect(screen.queryByText(EVERYWHERE)).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
  });

  it("ignores any other value of done", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ done: "<b>hi</b>" });
    expect(screen.queryByText(STAYS_SIGNED_IN)).toBeNull();
    expect(screen.queryByText(EVERYWHERE)).toBeNull();
    expect(screen.queryByText("hi")).toBeNull();
  });

  it("does not use the this-phone copy when all=1 is also present", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ all: "1", done: "phone" });
    expect(screen.getByText(EVERYWHERE)).toBeTruthy();
    expect(screen.queryByText(STAYS_SIGNED_IN)).toBeNull();
  });

  it("the this-phone button posts no return target of its own", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "salesbus", device: "1" });
    expect(document.querySelector('input[name="returnTo"]')).toBeNull();
  });
});

describe("a phone app's Sign out (device=1, ADR-0086)", () => {
  it("offers to sign out of Barrels on this phone, in plain words", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({});
    fetchAppLabel.mockResolvedValue("Salesbus");
    await show({ app: "salesbus", device: "1" });
    expect(
      screen.getByRole("heading", { name: "You signed out of Salesbus" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Sign out of Barrels on this phone" })
    ).toBeTruthy();
    expect(screen.queryByText("Sign in to Salesbus again")).toBeNull();
    expect(fetchAppLabel).toHaveBeenCalledWith("salesbus", 1500);
  });

  it("does not claim all apps when the account session is already gone", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ app: "salesbus", device: "1" });
    expect(screen.queryByText(ALL_APPS)).toBeNull();
    expect(fetchAppLabel).not.toHaveBeenCalled();
  });

  it("never looks up an app key that is not registry-shaped", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({});
    await show({ app: "../x", device: "1" });
    expect(fetchAppLabel).not.toHaveBeenCalled();
  });
});
