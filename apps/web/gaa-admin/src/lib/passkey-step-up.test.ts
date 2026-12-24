import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  authPageUrl,
  createPasskeyStepUpRequest,
  redeemPasskeyStepUp,
  sessionAccessToken,
} from "@/lib/passkey-step-up";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@/lib/server-session";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({ authAppUrl: "https://auth.example/" }),
}));
vi.mock("@/lib/server-session", () => ({
  authApiFetch: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(),
  readSessionCookie: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(exchangeSessionForAccessToken)
    .mockClear()
    .mockResolvedValue({ access_token: "synthetic-token" } as never);
  vi.mocked(authApiFetch).mockClear();
});

describe("sessionAccessToken", () => {
  it("is null when signed out, without trying an exchange", async () => {
    vi.mocked(readSessionCookie).mockResolvedValue(null);
    expect(await sessionAccessToken()).toBeNull();
    expect(exchangeSessionForAccessToken).not.toHaveBeenCalled();
  });

  it("is null when the session has ended", async () => {
    vi.mocked(readSessionCookie).mockResolvedValue("synthetic-session");
    vi.mocked(exchangeSessionForAccessToken).mockRejectedValue(
      new Error("ended")
    );
    expect(await sessionAccessToken()).toBeNull();
  });

  it("is the session's access token", async () => {
    vi.mocked(readSessionCookie).mockResolvedValue("synthetic-session");
    expect(await sessionAccessToken()).toBe("synthetic-token");
  });
});

describe("passkey step-up requests", () => {
  it("asks for a request for the named action as this session", async () => {
    await createPasskeyStepUpRequest("synthetic-token", "view_pay");
    expect(authApiFetch).toHaveBeenCalledWith(
      "/auth/passkeys/step-up/requests",
      expect.anything(),
      {
        accessToken: "synthetic-token",
        method: "POST",
        body: { action: "view_pay" },
      }
    );
  });

  it("redeems the request by its id", async () => {
    await redeemPasskeyStepUp("synthetic-token", "request-1");
    expect(authApiFetch).toHaveBeenCalledWith(
      "/auth/passkeys/step-up/redeem",
      expect.anything(),
      {
        accessToken: "synthetic-token",
        method: "POST",
        body: { request_id: "request-1" },
      }
    );
  });
});

describe("authPageUrl", () => {
  it("puts the request id in the fragment, encoded", () => {
    expect(authPageUrl("https://auth.example/passkey", "a b&c")).toBe(
      "https://auth.example/passkey#request=a%20b%26c"
    );
  });

  it.each([
    "https://auth.example.attacker.test/passkey",
    "http://auth.example/passkey",
    "https://auth.example:8443/passkey",
    "https://auth.example@attacker.test/passkey",
    "/passkey",
    "not a url",
  ])("refuses %s", (url) => {
    expect(authPageUrl(url, "request-1")).toBeNull();
  });
});
