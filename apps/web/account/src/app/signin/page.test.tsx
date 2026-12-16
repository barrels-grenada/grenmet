// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  })
);
vi.mock("next/navigation", () => ({ redirect }));

import SignIn from "./page";

describe("account /signin", () => {
  it("redirects on the server to /auth/start, with no page in between", async () => {
    await expect(
      SignIn({ searchParams: Promise.resolve({ returnTo: "/security" }) })
    ).rejects.toThrow("NEXT_REDIRECT /auth/start?returnTo=%2Fsecurity");
  });

  it("falls back to / for an unsafe returnTo", async () => {
    await expect(
      SignIn({
        searchParams: Promise.resolve({ returnTo: "https://evil.example" }),
      })
    ).rejects.toThrow("NEXT_REDIRECT /auth/start?returnTo=%2F");
  });

  it("keeps the 'did not finish' page for sign_in=expired", async () => {
    render(
      await SignIn({ searchParams: Promise.resolve({ sign_in: "expired" }) })
    );
    expect(screen.getByText("Sign-in did not finish")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Try again" }).getAttribute("href")
    ).toBe("/auth/start?returnTo=%2F");
  });
});
