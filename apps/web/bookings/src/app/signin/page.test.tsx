// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  })
);
vi.mock("next/navigation", () => ({ redirect }));

import SignIn from "./page";

describe("bookings /signin", () => {
  it("returns a customer to the public page they started on", async () => {
    await expect(
      SignIn({ searchParams: Promise.resolve({ returnTo: "/sea-salt-spa" }) })
    ).rejects.toThrow("NEXT_REDIRECT /auth/start?returnTo=%2Fsea-salt-spa");
  });

  it("never sends someone to /studio unasked", async () => {
    await expect(SignIn({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      "NEXT_REDIRECT /auth/start?returnTo=%2F"
    );
  });

  it("drops an unsafe returnTo", async () => {
    await expect(
      SignIn({ searchParams: Promise.resolve({ returnTo: "//evil.example" }) })
    ).rejects.toThrow("NEXT_REDIRECT /auth/start?returnTo=%2F");
  });
});
