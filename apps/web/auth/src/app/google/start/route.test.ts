import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ delete: vi.fn(), set: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock("@/lib/env", () => ({
  env: { NODE_ENV: "production", AUTH_ALLOWED_RETURN_HOSTS: "app.barrels.gd" },
}));
vi.mock("@/lib/modern-auth", () => ({
  googleStart: vi
    .fn()
    .mockResolvedValue({ authorization_url: "https://accounts.google.test/" }),
  modernCookieOptions: {},
}));

vi.mock("@/lib/terms-versions", () => ({
  currentTermsVersions: vi.fn().mockResolvedValue({
    privacy_version: "2031-02-03",
    terms_version: "2031-01-02",
  }),
}));

import { googleStart } from "@/lib/modern-auth";
import { currentTermsVersions } from "@/lib/terms-versions";
import { GET } from "./route";

afterEach(() => vi.clearAllMocks());

it("remembers a safe return address across the Google round trip", async () => {
  await GET(
    new NextRequest(
      "https://auth.barrels.gd/google/start?returnTo=%2Fcontinue%3Fapp%3Devents"
    )
  );
  expect(jar.set).toHaveBeenCalledWith(
    "google_return",
    "/continue?app=events",
    {}
  );
});

it("drops an off-site return address", async () => {
  await GET(
    new NextRequest(
      "https://auth.barrels.gd/google/start?returnTo=https%3A%2F%2Fevil.test%2F"
    )
  );
  expect(jar.set).not.toHaveBeenCalledWith(
    "google_return",
    expect.anything(),
    expect.anything()
  );
  expect(jar.delete).toHaveBeenCalledWith("google_return");
});

it("sends the versions the API reports with the start, not any of its own", async () => {
  await GET(new NextRequest("https://auth.barrels.gd/google/start"));
  expect(googleStart).toHaveBeenCalledWith(
    expect.objectContaining({
      privacy_version: "2031-02-03",
      terms_version: "2031-01-02",
    })
  );
});

it("still starts Google sign-in, with no versions, when the API cannot give them", async () => {
  vi.mocked(currentTermsVersions).mockResolvedValueOnce({});
  const response = await GET(
    new NextRequest("https://auth.barrels.gd/google/start")
  );
  expect(response.status).toBe(307);
  expect(googleStart).toHaveBeenCalledWith({
    browser_binding: expect.any(String),
  });
});
