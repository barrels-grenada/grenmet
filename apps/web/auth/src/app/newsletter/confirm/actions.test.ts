import { beforeEach, describe, expect, it, vi } from "vitest";

const authApiFetch = vi.fn();
const reportError = vi.fn();
vi.mock("@barrelsgd/auth/server", () => ({
  authApiFetch: (...args: unknown[]) => authApiFetch(...args),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));
vi.mock("@/lib/session", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));

import { confirmNewsletterAction } from "./actions";

function form(token: string) {
  const data = new FormData();
  data.set("token", token);
  return data;
}

beforeEach(() => {
  authApiFetch.mockReset();
  reportError.mockReset();
});

describe("confirmNewsletterAction", () => {
  it("posts the confirm and goes to the subscribed page", async () => {
    authApiFetch.mockResolvedValue({ email: "a@example.com" });
    await expect(confirmNewsletterAction(form("tok"))).rejects.toThrow(
      "REDIRECT /newsletter/confirm/done?email=a%40example.com"
    );
    expect(authApiFetch.mock.calls[0]?.[1]).toBe("/auth/newsletter/confirm");
  });

  it("sends a refused link back to the link page", async () => {
    authApiFetch.mockRejectedValue({ detail: "x", status: 400 });
    await expect(confirmNewsletterAction(form("tok"))).rejects.toThrow(
      "REDIRECT /newsletter/confirm"
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure and keeps the link usable", async () => {
    authApiFetch.mockRejectedValue({ detail: "x", status: 500 });
    await expect(confirmNewsletterAction(form("tok"))).rejects.toThrow(
      "error=failed"
    );
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("does nothing without a token", async () => {
    await expect(confirmNewsletterAction(form(""))).rejects.toThrow(
      "REDIRECT /newsletter/confirm"
    );
    expect(authApiFetch).not.toHaveBeenCalled();
  });
});
