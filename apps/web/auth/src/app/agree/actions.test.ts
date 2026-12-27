import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const readSessionCookie = vi.hoisted(() => vi.fn());
const exchange = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session")>()),
  exchangeSessionForAccessToken: exchange,
  readSessionCookie,
}));
const acceptTerms = vi.hoisted(() => vi.fn());
vi.mock("@/lib/terms-api", () => ({ AGREE_PATH: "/agree", acceptTerms }));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/return-to", () => ({
  getSafeReturnTo: (value: string | null) =>
    value?.startsWith("/") ? value : null,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import { AuthApiError } from "@barrelsgd/auth";
import { agreeAction } from "./actions";

const SIGNED_IN = {
  access_token: "token",
  user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
};

function form(returnTo: string, account = "ann") {
  const data = new FormData();
  data.set("account", account);
  data.set("returnTo", returnTo);
  return data;
}

async function outcome(promise: Promise<unknown>) {
  try {
    await promise;
    return "returned";
  } catch (error) {
    return (error as Error).message;
  }
}

afterEach(() => vi.resetAllMocks());

describe("agreeAction", () => {
  it("records the agreement once and carries on to returnTo", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchange.mockResolvedValue(SIGNED_IN);
    acceptTerms.mockResolvedValue({ needs_acceptance: false });
    expect(await outcome(agreeAction(form("/continue?app=events")))).toBe(
      "redirect:/continue?app=events"
    );
    expect(acceptTerms).toHaveBeenCalledTimes(1);
    expect(acceptTerms).toHaveBeenCalledWith("token");
  });

  it.each(["ben", ""])(
    "records nothing for another account, and asks who it is (%j)",
    async (account) => {
      readSessionCookie.mockResolvedValue("session");
      exchange.mockResolvedValue(SIGNED_IN);
      expect(await outcome(agreeAction(form("/x", account)))).toBe(
        `redirect:/?ask=1&returnTo=${encodeURIComponent("/x")}`
      );
      expect(acceptTerms).not.toHaveBeenCalled();
    }
  );

  it("goes to sign-in when there is no session", async () => {
    readSessionCookie.mockResolvedValue(null);
    expect(await outcome(agreeAction(form("")))).toBe("redirect:/");
    expect(acceptTerms).not.toHaveBeenCalled();
  });

  it("reloads the screen when the text changed while it was open (409)", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchange.mockResolvedValue(SIGNED_IN);
    acceptTerms.mockRejectedValue(new AuthApiError(409, "changed"));
    expect(await outcome(agreeAction(form("/x")))).toBe(
      `redirect:/agree?returnTo=${encodeURIComponent("/x")}`
    );
  });

  it("shows a notice when saving fails, and reports the error", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchange.mockResolvedValue(SIGNED_IN);
    acceptTerms.mockRejectedValue(new Error("down"));
    expect(await outcome(agreeAction(form("")))).toBe(
      "redirect:/agree?failed=1"
    );
    expect(reportError).toHaveBeenCalled();
  });

  it("asks who it is when the auth service can't say", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchange.mockRejectedValue(new AuthApiError(503, "Down"));
    expect(await outcome(agreeAction(form("/x")))).toBe(
      `redirect:/?ask=1&returnTo=${encodeURIComponent("/x")}`
    );
    expect(acceptTerms).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalled();
  });
});
