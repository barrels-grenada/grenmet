import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { authApiFetch, redirect, reportError, revalidatePath } = vi.hoisted(
  () => ({
    authApiFetch: vi.fn(),
    redirect: vi.fn((url: string) => {
      throw new Error(`REDIRECT ${url}`);
    }),
    reportError: vi.fn(),
    revalidatePath: vi.fn(),
  })
);

vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "kezia@example.com",
    name: null,
    userId: "11111111-1111-4111-8111-111111111111",
  })),
}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", () => ({ redirect }));

import type { UsernameFormState } from "@/lib/profile-form";
import { saveUsernameAction } from "./actions";

const START: UsernameFormState = {
  fieldErrors: {},
  formError: null,
  values: { username: "" },
};

function form(username: string): FormData {
  const data = new FormData();
  data.set("account", "11111111-1111-4111-8111-111111111111");
  data.set("username", username);
  return data;
}

beforeEach(() => {
  authApiFetch.mockReset();
  reportError.mockClear();
  revalidatePath.mockClear();
  redirect.mockClear();
});

describe("saveUsernameAction", () => {
  it("sends the lower-cased name with a PUT and returns to the profile", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(saveUsernameAction(START, form(" Kezia.M "))).rejects.toThrow(
      "REDIRECT /profile?saved=username"
    );

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      "/auth/users/me/username",
      expect.anything(),
      { accessToken: "tok-1", body: { username: "kezia.m" }, method: "PUT" }
    );
    expect(revalidatePath).toHaveBeenCalledWith("/profile");
    expect(reportError).not.toHaveBeenCalled();
  });

  it("does not call the API for an empty name", async () => {
    const state = await saveUsernameAction(START, form("  "));

    expect(state.fieldErrors).toEqual({ username: "Enter a username." });
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it.each([409, 422])("shows the API's sentence for a %i", async (status) => {
    authApiFetch.mockRejectedValue(
      new AuthApiError(status, "That username isn't available. Choose another.")
    );

    const state = await saveUsernameAction(START, form("admin"));

    expect(state.fieldErrors).toEqual({
      username: "That username isn't available. Choose another.",
    });
    expect(state.values).toEqual({ username: "admin" });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("says the name is locked when the API refuses with 403 and the state is locked", async () => {
    authApiFetch
      .mockRejectedValueOnce(new AuthApiError(403, "locked"))
      .mockResolvedValueOnce({ state: "locked" });

    const state = await saveUsernameAction(START, form("kezia.m"));

    expect(state.formError).toContain("can't be changed any more");
  });

  it("asks for a fresh sign-in on a 403 that is not the lock", async () => {
    authApiFetch
      .mockRejectedValueOnce(new AuthApiError(403, "Forbidden"))
      .mockResolvedValueOnce({ state: "fix" });

    const state = await saveUsernameAction(START, form("kezia.m"));

    expect(state.formError).toContain("Sign in again");
  });

  it("reports an unexpected failure and keeps what was typed", async () => {
    authApiFetch.mockRejectedValue(new Error("boom"));

    const state = await saveUsernameAction(START, form("kezia.m"));

    expect(state.formError).toBe(
      "Your username could not be saved. Try again."
    );
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "account-profile-username"
    );
  });
});

it.each([
  ["22222222-2222-4222-8222-222222222222", "another account is signed in now"],
  ["", "this page is out of date"],
])(
  "saveUsernameAction saves nothing for a page of %j",
  async (account, why) => {
    const data = form("kezia.m");
    data.set("account", account);
    expect(await saveUsernameAction(START, data)).toEqual({
      fieldErrors: {},
      formError: expect.stringContaining(`Nothing was changed: ${why}`),
      values: { username: "kezia.m" },
    });
    expect(authApiFetch).not.toHaveBeenCalled();
  }
);
