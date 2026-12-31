// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const loadSecurity = vi.hoisted(() => vi.fn());
const mayAddPasskey = vi.hoisted(() => vi.fn());
vi.mock("@/app/security/actions", () => ({ loadSecurity }));
vi.mock("@/lib/passkeys-api", () => ({ mayAddPasskey }));
vi.mock("@/env", () => ({
  env: { ACCOUNT_APP_URL: "https://account.test/" },
}));
vi.mock("@/lib/auth-links", () => ({
  authPageUrl: (path: string) => `https://auth.test${path}`,
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("@/lib/session", () => ({
  requireSessionDetails: vi.fn(async () => ({
    access_token: "tok",
    user: { email: "kim@example.com", id: "kim" },
  })),
}));
vi.mock("@/app/security/password/add-password-form", () => ({
  AddPasswordForm: (props: Record<string, unknown>) => (
    <pre data-testid="form">{JSON.stringify(props)}</pre>
  ),
}));
vi.mock("@/components/account-page", () => ({
  AccountPage: ({
    children,
    title,
  }: {
    children: React.ReactNode;
    title: string;
  }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));

import WayBackInPage from "./page";

const DEVICE = /This device/u;
const PASSWORD = /A password/u;
const NOT_NOW = "Not now, keep sending me codes";

const open = (params: Record<string, string> = {}) =>
  WayBackInPage({ searchParams: Promise.resolve(params) });

beforeEach(() => {
  loadSecurity.mockResolvedValue({
    has_password: false,
    password_proof_fresh: true,
  });
  mayAddPasskey.mockResolvedValue("yes");
});
afterEach(cleanup);

it("offers this device, a password and neither", async () => {
  render(await open());
  const device = new URL(
    screen.getByRole("link", { name: DEVICE }).getAttribute("href") ?? ""
  );
  expect(device.origin + device.pathname).toBe(
    "https://auth.test/passkeys/new"
  );
  expect(device.searchParams.get("returnTo")).toBe(
    "https://account.test/work?new=1"
  );
  expect(screen.getByRole("link", { name: PASSWORD })).toHaveAttribute(
    "href",
    "/welcome/work?way=password"
  );
  expect(screen.getByRole("link", { name: NOT_NOW })).toHaveAttribute(
    "href",
    "/work?new=1"
  );
});

it("does not offer this device where it cannot work", async () => {
  mayAddPasskey.mockResolvedValue("no");
  render(await open());
  expect(screen.queryByRole("link", { name: DEVICE })).toBeNull();
  expect(screen.getByRole("link", { name: PASSWORD })).toBeInTheDocument();
});

it("asks for a password of 15 characters and goes on after it", async () => {
  render(await open({ way: "password" }));
  expect(
    JSON.parse(screen.getByTestId("form").textContent ?? "")
  ).toMatchObject({ doneHref: "/work?new=1", minLength: 15, proofFresh: true });
});

it.each([
  ["has a password", { has_password: true }, "yes"],
  ["has a passkey", { has_password: false }, "has-one"],
])("does not ask somebody who %s", async (_, security, passkey) => {
  loadSecurity.mockResolvedValue(security);
  mayAddPasskey.mockResolvedValue(passkey);
  await expect(open()).rejects.toThrow("redirect:/work?new=1");
});

it("never stops the person when their settings cannot be read", async () => {
  loadSecurity.mockRejectedValue(new Error("down"));
  await expect(open()).rejects.toThrow("redirect:/work?new=1");
});
