import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.fn();
const exchangeSessionForAccessToken = vi.fn();
const authApiFetch = vi.fn();

vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie: (...args: unknown[]) => readSessionCookie(...args),
  authApiFetch: (...args: unknown[]) => authApiFetch(...args),
  exchangeSessionForAccessToken: (...args: unknown[]) =>
    exchangeSessionForAccessToken(...args),
}));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const { decideGate, getSectionGate, getStaffGate, requireGate } = await import(
  "@/lib/staff-gate"
);

const staffer = {
  email: "owner@barrels.gd",
  full_name: "Owner",
  id: "a1",
  is_active: true,
  is_superuser: true,
};

describe("decideGate", () => {
  it("admits an active superuser with their access token", () => {
    expect(decideGate(staffer, "token")).toEqual({
      status: "staff",
      accessToken: "token",
      email: "owner@barrels.gd",
      name: "Owner",
      isSuperuser: true,
      keys: [],
      userId: "a1",
    });
  });

  it("admits a holder of the console access key", () => {
    expect(
      decideGate({ ...staffer, is_superuser: false }, "token", [
        "app.barrels-admin.access",
      ])
    ).toMatchObject({ status: "staff", isSuperuser: false });
  });

  it("refuses an approved account that is not a superuser", () => {
    expect(decideGate({ ...staffer, is_superuser: false }, "token")).toEqual({
      status: "refused",
      email: "owner@barrels.gd",
      userId: "a1",
    });
  });

  it("refuses an inactive superuser", () => {
    expect(decideGate({ ...staffer, is_active: false }, "token").status).toBe(
      "refused"
    );
  });
});

describe("getStaffGate", () => {
  beforeEach(() => {
    readSessionCookie.mockReset();
    exchangeSessionForAccessToken.mockReset();
    authApiFetch.mockReset().mockResolvedValue({ console_keys: [] });
  });

  it("is signed out without a cookie and never calls the API", async () => {
    readSessionCookie.mockResolvedValue(null);
    expect(await getStaffGate()).toEqual({ status: "signed-out" });
    expect(exchangeSessionForAccessToken).not.toHaveBeenCalled();
  });

  it("lets a superuser session through", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchangeSessionForAccessToken.mockResolvedValue({
      access_token: "jwt",
      user: staffer,
    });
    const gate = await getStaffGate();
    expect(gate.status).toBe("staff");
  });

  it("admits a holder of the console key and carries their keys", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchangeSessionForAccessToken.mockResolvedValue({
      access_token: "jwt",
      user: { ...staffer, is_superuser: false },
    });
    authApiFetch.mockResolvedValue({
      console_keys: ["app.barrels-admin.access", "audit.entries.read"],
    });
    expect(await getStaffGate()).toMatchObject({
      status: "staff",
      isSuperuser: false,
      keys: ["app.barrels-admin.access", "audit.entries.read"],
    });
  });

  it("does not ask for keys when the account is a superuser", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchangeSessionForAccessToken.mockResolvedValue({
      access_token: "jwt",
      user: staffer,
    });
    expect(await getStaffGate()).toMatchObject({
      isSuperuser: true,
      keys: [],
    });
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("refuses a non-superuser session", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchangeSessionForAccessToken.mockResolvedValue({
      access_token: "jwt",
      user: { ...staffer, is_superuser: false },
    });
    expect((await getStaffGate()).status).toBe("refused");
  });

  it.each([401, 403])("treats API status %i as signed out", async (status) => {
    readSessionCookie.mockResolvedValue("session");
    exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(status, "nope")
    );
    expect(await getStaffGate()).toEqual({ status: "signed-out" });
  });

  it("lets an outage reach the error boundary", async () => {
    readSessionCookie.mockResolvedValue("session");
    exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(502, "bad gateway")
    );
    await expect(getStaffGate()).rejects.toMatchObject({
      status: 502,
      message: "bad gateway",
    });
  });
});

describe("requireGate", () => {
  it("sends signed-out visitors to sign in with a return path", async () => {
    readSessionCookie.mockResolvedValue(null);
    await expect(requireGate("/organisations")).rejects.toMatchObject({
      message: "redirect:/signin?returnTo=%2Forganisations",
    });
  });
});

describe("getSectionGate and requireGate", () => {
  beforeEach(() => {
    readSessionCookie.mockResolvedValue("session");
    exchangeSessionForAccessToken.mockResolvedValue({
      access_token: "jwt",
      user: { ...staffer, is_superuser: false },
    });
  });

  it("refuses a holder without the section's key", async () => {
    authApiFetch.mockResolvedValue({
      console_keys: ["app.barrels-admin.access", "user.read.all"],
    });
    expect((await getSectionGate("/flags")).status).toBe("refused");
    expect((await requireGate("/flags")).status).toBe("refused");
  });

  it("lets a holder open the section their key opens", async () => {
    authApiFetch.mockResolvedValue({
      console_keys: ["app.barrels-admin.access", "feature_flags.manage"],
    });
    expect((await getSectionGate("/flags")).status).toBe("staff");
  });

  it("refuses a holder on a superuser-only section", async () => {
    authApiFetch.mockResolvedValue({
      console_keys: ["app.barrels-admin.access", "billing.manage"],
    });
    expect((await getSectionGate("/payments")).status).toBe("refused");
  });
});
