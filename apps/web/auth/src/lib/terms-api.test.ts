import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const authApiFetch = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
const exchangeSessionForAccessToken = vi.hoisted(() => vi.fn());
vi.mock("./session", async (original) => ({
  ...(await original<typeof import("./session")>()),
  exchangeSessionForAccessToken,
}));

import { AuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";
import {
  acceptTerms,
  agreeDestination,
  agreeDestinationForSession,
} from "./terms-api";

afterEach(() => vi.resetAllMocks());

describe("agreeDestinationForSession", () => {
  const returnTo = "/continue?app=events&state=s" as Route;

  it.each([
    [true, `${returnTo}&account=ann`],
    [false, returnTo],
  ])("names the account of the session (%s)", async (namesAccount, next) => {
    exchangeSessionForAccessToken.mockResolvedValueOnce({
      access_token: "token",
      user: { id: "ann" },
    });
    authApiFetch.mockResolvedValueOnce({ needs_acceptance: true });
    expect(
      await agreeDestinationForSession("session", returnTo, { namesAccount })
    ).toBe(`/agree?returnTo=${encodeURIComponent(next)}`);
  });
});

describe("agreeDestination", () => {
  it("sends an account that has not agreed to the Agree screen, keeping returnTo", async () => {
    authApiFetch.mockResolvedValueOnce({ needs_acceptance: true });
    const destination = await agreeDestination(
      "token",
      "/continue?app=events&state=s" as Route
    );
    expect(destination).toBe(
      `/agree?returnTo=${encodeURIComponent("/continue?app=events&state=s")}`
    );
  });

  it("lets an account that already agreed straight through", async () => {
    authApiFetch.mockResolvedValueOnce({ needs_acceptance: false });
    expect(await agreeDestination("token", null)).toBeNull();
  });

  it("never blocks a sign-in because the check failed", async () => {
    authApiFetch.mockRejectedValueOnce(new Error("down"));
    expect(await agreeDestination("token", null)).toBeNull();
    expect(reportError).toHaveBeenCalled();
    authApiFetch.mockRejectedValueOnce(new AuthApiError(404, "Not found"));
    expect(await agreeDestination("token", null)).toBeNull();
  });
});

describe("acceptTerms", () => {
  it("posts back the versions the API returns, not any this build knows", async () => {
    // The API is ahead of (or behind) this build: whatever it says is what is posted.
    authApiFetch
      .mockResolvedValueOnce({
        needs_acceptance: true,
        privacy_version: "2099-05-06",
        terms_version: "2099-04-05",
      })
      .mockResolvedValueOnce({ needs_acceptance: false });
    await acceptTerms("token");
    expect(authApiFetch.mock.calls[0]?.[1]).toBe("/auth/users/me/terms");
    expect(authApiFetch.mock.calls[0]?.[3]).toEqual({
      accessToken: "token",
      method: "GET",
    });
    expect(authApiFetch.mock.calls[1]?.[3]).toEqual({
      accessToken: "token",
      body: { privacy_version: "2099-05-06", terms_version: "2099-04-05" },
      method: "POST",
    });
  });
});
