import { beforeEach, describe, expect, it, vi } from "vitest";

const { redirect, reportError, set, updateMyProfile } = vi.hoisted(() => ({
  reportError: vi.fn(),
  updateMyProfile: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
  set: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ set }) }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/account-profile-api", () => ({ updateMyProfile }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "ann" })),
}));

import { finishOnboardingAction } from "./actions";

function form(account = "ann") {
  const data = new FormData();
  data.set("account", account);
  return data;
}

beforeEach(() => {
  set.mockClear();
  redirect.mockClear();
  reportError.mockClear();
  updateMyProfile.mockReset();
});

describe("finishOnboardingAction", () => {
  it("records the skip on the account so it holds on every device, and keeps the cookie fallback", async () => {
    updateMyProfile.mockResolvedValue({});
    await expect(finishOnboardingAction(form())).rejects.toThrow("REDIRECT /");

    expect(updateMyProfile).toHaveBeenCalledWith("tok-1", {
      onboarding_skipped: true,
    });
    expect(set).toHaveBeenCalledWith(
      "account_onboarding_done",
      "1",
      expect.objectContaining({
        httpOnly: true,
        maxAge: 31_536_000,
        path: "/",
        sameSite: "lax",
        secure: false,
      })
    );
  });

  it("still sets the cookie and goes home when the account save fails", async () => {
    updateMyProfile.mockRejectedValue(new Error("down"));

    await expect(finishOnboardingAction(form())).rejects.toThrow("REDIRECT /");

    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      "account-onboarding-skip"
    );
    expect(set).toHaveBeenCalledWith(
      "account_onboarding_done",
      "1",
      expect.any(Object)
    );
  });

  it("records nothing from a page of another account", async () => {
    await expect(finishOnboardingAction(form("ben"))).rejects.toThrow(
      "REDIRECT /"
    );
    expect(updateMyProfile).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});
