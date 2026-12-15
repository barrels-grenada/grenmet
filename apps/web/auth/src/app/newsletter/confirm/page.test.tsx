// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authApiFetch = vi.fn();
const reportError = vi.fn();
vi.mock("@barrelsgd/auth/server", () => ({
  authApiFetch: (...args: unknown[]) => authApiFetch(...args),
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));
vi.mock("@/lib/session", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));
vi.mock("@/components/auth-shell", () => ({
  AuthHeading: ({
    children,
    title,
  }: {
    children: React.ReactNode;
    title: string;
  }) => (
    <div>
      <h1>{title}</h1>
      <p>{children}</p>
    </div>
  ),
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));

import NewsletterConfirmPage from "./page";

beforeEach(() => {
  authApiFetch.mockReset();
  reportError.mockReset();
});
afterEach(cleanup);

async function show(params: Record<string, string>) {
  render(
    await NewsletterConfirmPage({ searchParams: Promise.resolve(params) })
  );
}

describe("the newsletter confirmation page", () => {
  it("confirms, then offers the ordinary front door with the address filled in", async () => {
    authApiFetch.mockResolvedValue({ email: "a@example.com" });
    await show({ token: "tok" });
    expect(
      screen.getByRole("heading", { name: "You're subscribed" })
    ).toBeTruthy();
    const form = document.querySelector("form") as HTMLFormElement;
    expect(form.getAttribute("action")).toBe("/code");
    expect(form.getAttribute("method")).toBe("get");
    expect(
      (form.querySelector("input[name=email]") as HTMLInputElement).value
    ).toBe("a@example.com");
    expect(
      screen.getByRole("button", { name: "Create your Barrels account" })
    ).toBeTruthy();
    expect(authApiFetch.mock.calls[0]?.[1]).toBe("/auth/newsletter/confirm");
  });

  it("opens no session: it never calls a sign-in route", async () => {
    authApiFetch.mockResolvedValue({ email: "a@example.com" });
    await show({ token: "tok" });
    expect(authApiFetch).toHaveBeenCalledTimes(1);
  });

  it("says so when the link is used or expired", async () => {
    authApiFetch.mockRejectedValue({ detail: "x", status: 400 });
    await show({ token: "tok" });
    expect(
      screen.getByRole("heading", { name: "This link can't be used" })
    ).toBeTruthy();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure without the token", async () => {
    authApiFetch.mockRejectedValue({ detail: "x", status: 500 });
    await show({ token: "tok" });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(reportError.mock.calls)).not.toContain("tok");
  });

  it("refuses a missing token without calling the API", async () => {
    await show({});
    expect(authApiFetch).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { name: "This link can't be used" })
    ).toBeTruthy();
  });
});
