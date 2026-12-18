// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ linkSignInAction: vi.fn() }));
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

import CodeLinkPage from "./page";

afterEach(cleanup);

async function show(params: Record<string, string>) {
  render(await CodeLinkPage({ searchParams: Promise.resolve(params) }));
}

describe("the Continue link page", () => {
  it("only shows a button: opening the link signs nobody in", async () => {
    await show({ token: "abc" });
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    expect(
      (document.querySelector("input[name=token]") as HTMLInputElement).value
    ).toBe("abc");
  });

  it("tells another device to go back to the one that started", async () => {
    await show({ error: "other_device", token: "abc" });
    expect(
      screen.getByText("Open this on the device you started on")
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("shows the authenticator field when two-step is on", async () => {
    await show({ error: "mfa", token: "abc" });
    expect(document.querySelector("input[name=totp_code]")).not.toBeNull();
  });

  it("has no form for a missing or used link", async () => {
    await show({});
    expect(screen.getByText("This link can't be used")).toBeTruthy();
    expect(document.querySelector("form")).toBeNull();
  });
});
