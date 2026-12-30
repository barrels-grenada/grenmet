// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const signedInPerson = vi.hoisted(() => vi.fn());
const readSessionCookie = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({ readSessionCookie }));
vi.mock("@/lib/signed-in-person", () => ({ signedInPerson }));
vi.mock("@/app/actions", () => ({ signOutThisDeviceAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/lib/env", () => ({
  env: { AUTH_APP_URL: "https://auth.barrels.gd", NODE_ENV: "production" },
}));

import SignOutPage from "./page";

const THIS_DEVICE = /on this device\. Your other devices stay signed in/u;
const SIGNED_IN_AS = /signed in as Keisha Baptiste/u;

const open = (returnTo?: string) =>
  SignOutPage({ searchParams: Promise.resolve({ returnTo }) });

afterEach(cleanup);
beforeEach(() => {
  readSessionCookie.mockResolvedValue("account-session");
  signedInPerson.mockResolvedValue({
    email: "keisha@example.com",
    id: "account-id",
    name: "Keisha Baptiste",
  });
});

it("asks first, for the named account only", async () => {
  const { container } = render(await open("https://barrels.gd/"));
  expect(screen.getByText(SIGNED_IN_AS)).toBeTruthy();
  expect(screen.getByText(THIS_DEVICE)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  expect(
    container.querySelector<HTMLInputElement>('input[name="account"]')?.value
  ).toBe("account-id");
  expect(
    screen.getByRole("link", { name: "Stay signed in" }).getAttribute("href")
  ).toBe("https://barrels.gd/");
});

it("goes back only to a known address", async () => {
  render(await open("https://evil.example/"));
  expect(
    screen.getByRole("link", { name: "Stay signed in" }).getAttribute("href")
  ).toBe("/");
});

it("has nothing to ask when nobody is signed in", async () => {
  signedInPerson.mockResolvedValue(null);
  readSessionCookie.mockResolvedValue(null);
  await expect(open()).rejects.toThrow("redirect /signed-out");
});

it("still signs this browser out while the sign-in service is down", async () => {
  const outage = new Error("sign-in service is down");
  signedInPerson.mockRejectedValue(outage);
  const { container } = render(await open("https://barrels.gd/"));
  expect(
    screen.getByRole("button", { name: "Sign out on this browser" })
  ).toBeTruthy();
  expect(container.querySelector('input[name="account"]')).toBeNull();
  expect(reportError).toHaveBeenCalledWith(outage, "auth-session");
});

it("offers to end a locked sign-in, which answers like nobody", async () => {
  signedInPerson.mockResolvedValue(null);
  const { container } = render(await open("https://barrels.gd/"));
  expect(
    screen.getByRole("button", { name: "Sign out on this browser" })
  ).toBeTruthy();
  // Nobody can say whose it is, so the form names nobody: this browser only.
  expect(container.querySelector('input[name="account"]')).toBeNull();
});
