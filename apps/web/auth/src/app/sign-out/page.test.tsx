// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const signedInPerson = vi.hoisted(() => vi.fn());
vi.mock("@/lib/signed-in-person", () => ({ signedInPerson }));
vi.mock("@/app/actions", () => ({ signOutAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/lib/env", () => ({
  env: { AUTH_APP_URL: "https://auth.barrels.gd", NODE_ENV: "production" },
}));

import SignOutPage from "./page";

const SIGNED_IN_AS = /signed in as Keisha Baptiste/u;

const open = (returnTo?: string) =>
  SignOutPage({ searchParams: Promise.resolve({ returnTo }) });

afterEach(cleanup);
beforeEach(() => {
  signedInPerson.mockResolvedValue({
    email: "keisha@example.com",
    id: "account-id",
    name: "Keisha Baptiste",
  });
});

it("asks first, for the named account only", async () => {
  const { container } = render(await open("https://barrels.gd/"));
  expect(screen.getByText(SIGNED_IN_AS)).toBeTruthy();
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
  await expect(open()).rejects.toThrow("redirect /signed-out");
});
