import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const offered = vi.hoisted(() => ({ value: false }));
const hasPasskeyOffer = vi.hoisted(() =>
  vi.fn(() => Promise.resolve(offered.value))
);
const rememberPasskeyOffer = vi.hoisted(() =>
  vi.fn(() => {
    offered.value = true;
    return Promise.resolve();
  })
);
vi.mock("./passkey-cookies", () => ({
  hasPasskeyOffer,
  rememberPasskeyOffer,
}));

const listPasskeys = vi.hoisted(() => vi.fn());
const passkeyEligibility = vi.hoisted(() => vi.fn());
vi.mock("./passkey-api", () => ({ listPasskeys, passkeyEligibility }));

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));

const exchangeSessionForAccessToken = vi.hoisted(() => vi.fn());
vi.mock("./session", () => ({
  exchangeSessionForAccessToken,
  isAuthApiError: (error: unknown) => error instanceof AuthApiError,
}));

import {
  passkeyAvailableForSession,
  passkeyUpgradeDestination,
} from "./passkey-offer";

beforeEach(() => {
  offered.value = false;
  listPasskeys.mockReset();
  passkeyEligibility.mockReset();
  passkeyEligibility.mockResolvedValue({ can_register: true });
  exchangeSessionForAccessToken.mockReset();
  reportError.mockReset();
});

describe("passkeyUpgradeDestination", () => {
  it("offers the prompt once to an account with no passkey, keeping returnTo", async () => {
    listPasskeys.mockResolvedValue([]);

    const first = await passkeyUpgradeDestination("access", "/continue?app=x");
    expect(first).toBe("/passkeys/new?returnTo=%2Fcontinue%3Fapp%3Dx");
    expect(rememberPasskeyOffer).toHaveBeenCalledTimes(1);

    // The marker is set now: the next code sign-in goes straight on.
    const second = await passkeyUpgradeDestination("access", "/continue?app=x");
    expect(second).toBeNull();
    expect(listPasskeys).toHaveBeenCalledTimes(1);
  });

  it("offers with no returnTo to the bare prompt", async () => {
    listPasskeys.mockResolvedValue([]);
    expect(await passkeyUpgradeDestination("access", null)).toBe(
      "/passkeys/new"
    );
  });

  it("does not offer to an account outside the pilot, and leaves the marker unset", async () => {
    listPasskeys.mockResolvedValue([]);
    passkeyEligibility.mockResolvedValue({ can_register: false });
    expect(await passkeyUpgradeDestination("access", null)).toBeNull();
    expect(rememberPasskeyOffer).not.toHaveBeenCalled();
  });

  it("does not offer to an account that already has a passkey", async () => {
    listPasskeys.mockResolvedValue([{ id: "p1" }]);
    expect(await passkeyUpgradeDestination("access", null)).toBeNull();
    expect(rememberPasskeyOffer).not.toHaveBeenCalled();
  });

  it("does not offer when the passkeys flag is off (the API answers 404)", async () => {
    listPasskeys.mockRejectedValue(new AuthApiError(404, "Not found"));
    expect(await passkeyUpgradeDestination("access", null)).toBeNull();
    expect(rememberPasskeyOffer).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("never blocks sign-in: a server fault means no prompt, and is reported", async () => {
    listPasskeys.mockRejectedValue(new AuthApiError(500, "Boom"));
    expect(await passkeyUpgradeDestination("access", "/")).toBeNull();
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("does not wrap a sign-in already headed for the prompt", async () => {
    listPasskeys.mockResolvedValue([]);
    expect(
      await passkeyUpgradeDestination(
        "access",
        "/passkeys/new?returnTo=%2Fcontinue"
      )
    ).toBeNull();
    expect(
      await passkeyUpgradeDestination("access", "/passkeys/new")
    ).toBeNull();
    expect(listPasskeys).not.toHaveBeenCalled();
    expect(rememberPasskeyOffer).not.toHaveBeenCalled();
  });
});

describe("passkeyAvailableForSession", () => {
  beforeEach(() => {
    exchangeSessionForAccessToken.mockResolvedValue({ access_token: "access" });
  });

  it("is true when the API says the account may register", async () => {
    expect(await passkeyAvailableForSession("session")).toBe(true);
    expect(passkeyEligibility).toHaveBeenCalledWith("access");
  });

  it("is false outside the pilot", async () => {
    passkeyEligibility.mockResolvedValue({ can_register: false });
    expect(await passkeyAvailableForSession("session")).toBe(false);
  });

  it("is false, quietly, when the flag is off (404)", async () => {
    passkeyEligibility.mockRejectedValue(new AuthApiError(404, "Not found"));
    expect(await passkeyAvailableForSession("session")).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("is false and reported on a server fault", async () => {
    passkeyEligibility.mockRejectedValue(new AuthApiError(500, "Boom"));
    expect(await passkeyAvailableForSession("session")).toBe(false);
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
