import { ResponseError } from "@barrelsgd/api-client";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mockCookies = {
  delete: vi.fn(),
  get: vi.fn((_name?: string): { value: string } | undefined => ({
    value: "binding",
  })),
  set: vi.fn(),
};
const mode = vi.hoisted(() => ({ nodeEnv: "production" }));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve(mockCookies),
}));
vi.mock("@/lib/env", () => ({
  env: {
    AUTH_APP_URL: "https://auth.staging.barrels.gd",
    get NODE_ENV() {
      return mode.nodeEnv;
    },
  },
}));
vi.mock("@/lib/modern-auth", () => ({
  googleComplete: vi
    .fn()
    .mockResolvedValue({ challenge: "challenge", requires_totp: false }),
  googleFinish: vi.fn().mockResolvedValue({
    access_token: "access-token",
    session_token: "session-token",
    user: { id: "ann" },
    session_expires_at: "2030-01-01T00:00:00Z",
  }),
  modernCookieOptions: {
    httpOnly: true,
    maxAge: 600,
    path: "/",
    sameSite: "lax",
    secure: true,
  },
}));
vi.mock("@/lib/session", () => ({ writeSessionCookie: vi.fn() }));
vi.mock("@/lib/return-to", () => ({
  getSafeReturnTo: (value: string | undefined) =>
    value === "/continue?app=docs" ||
    value === "https://docs.staging.barrels.gd/"
      ? value
      : null,
}));
const passkeyUpgradeDestination = vi.hoisted(() => vi.fn());
vi.mock("@/lib/passkey-offer", () => ({ passkeyUpgradeDestination }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { googleComplete, googleFinish } from "@/lib/modern-auth";
import { reportError } from "@/lib/report-error";
import { writeSessionCookie } from "@/lib/session";
import { GET } from "./route";

// The sentence the API sends. The API test pins it on the API side.
const NO_ACCOUNT_DETAIL =
  "No active Barrels account is available for that Google email.";

const CALLBACK = "http://0.0.0.0:3000/google/callback?code=code&state=state";

/** The error the generated client throws for a non-2xx answer from the API. */
function apiError(status: number, detail: string) {
  return new ResponseError({
    data: { detail },
    status,
    statusText: "error",
    request: new Request("https://api.test/api/v1/auth/google/complete"),
    response: new Response(null, { status }),
  });
}

function redirectTarget(response: Response): URL {
  const value = response.headers.get("location");
  expect(value).not.toBeNull();
  return new URL(value ?? "");
}

function expectBindingCleared() {
  expect(mockCookies.delete).toHaveBeenCalledWith({
    name: "__Host-google_binding",
    path: "/",
    secure: true,
  });
}

beforeEach(() => {
  mode.nodeEnv = "production";
  passkeyUpgradeDestination.mockResolvedValue(null);
  mockCookies.get.mockReturnValue({ value: "binding" });
});

it.each(["production", "development"])(
  "sends no-store on success, cancellation and the code prompt in %s",
  async (nodeEnv) => {
    mode.nodeEnv = nodeEnv;
    const cancelled = await GET(
      new NextRequest(new URL("?error=access_denied", CALLBACK))
    );
    const finished = await GET(new NextRequest(CALLBACK));
    vi.mocked(googleComplete).mockResolvedValueOnce({
      challenge: "challenge",
      requires_totp: true,
    });
    const waiting = await GET(new NextRequest(CALLBACK));
    expect(redirectTarget(cancelled).pathname).toBe("/google/sign-in-failed");
    expect(redirectTarget(finished).pathname).toBe("/");
    expect(redirectTarget(waiting).pathname).toBe("/google/confirm");
    for (const response of [cancelled, finished, waiting]) {
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  }
);

afterEach(() => vi.clearAllMocks());

function cookiesByName(returnTo?: string) {
  mockCookies.get.mockImplementation((name?: string) => {
    if (name === "__Host-google_binding") return { value: "binding" };
    return name === "__Host-google_return" && returnTo
      ? { value: returnTo }
      : undefined;
  });
}

it("finishes sign-in in the callback when no code is needed, with no page between", async () => {
  cookiesByName();
  const response = await GET(new NextRequest(CALLBACK));
  expect(response.headers.get("location")).toBe(
    "https://auth.staging.barrels.gd/"
  );
  expect(googleFinish).toHaveBeenCalledWith({ challenge: "challenge" });
  expect(writeSessionCookie).toHaveBeenCalledWith(
    "session-token",
    "2030-01-01T00:00:00Z"
  );
  expect(mockCookies.delete).toHaveBeenCalledWith({
    name: "__Host-google_return",
    path: "/",
    secure: true,
  });
  expect(reportError).not.toHaveBeenCalled();
  expectBindingCleared();
});

it("returns to a safe local return address", async () => {
  cookiesByName("/continue?app=docs");
  const response = await GET(new NextRequest(CALLBACK));
  expect(response.headers.get("location")).toBe(
    "https://auth.staging.barrels.gd/continue?app=docs&account=ann"
  );
});

it("returns to an allowed app origin", async () => {
  cookiesByName("https://docs.staging.barrels.gd/");
  const response = await GET(new NextRequest(CALLBACK));
  expect(response.headers.get("location")).toBe(
    "https://docs.staging.barrels.gd/"
  );
});

it.each([
  "https://evil.example/steal",
  "//evil.example/x",
  "javascript:alert(1)",
])("never redirects to an unsafe return address %s", async (bad) => {
  cookiesByName(bad);
  const response = await GET(new NextRequest(CALLBACK));
  expect(response.headers.get("location")).toBe(
    "https://auth.staging.barrels.gd/"
  );
  expect(writeSessionCookie).toHaveBeenCalledOnce();
});

it("sends a person with an authenticator to the code page and signs nobody in", async () => {
  cookiesByName();
  vi.mocked(googleComplete).mockResolvedValueOnce({
    challenge: "two-step-challenge",
    requires_totp: true,
  });
  const response = await GET(new NextRequest(CALLBACK));
  expect(response.headers.get("location")).toBe(
    "https://auth.staging.barrels.gd/google/confirm?mfa=1"
  );
  expect(mockCookies.set).toHaveBeenCalledWith(
    "__Host-google_challenge",
    "two-step-challenge",
    expect.anything()
  );
  expect(googleFinish).not.toHaveBeenCalled();
  expect(writeSessionCookie).not.toHaveBeenCalled();
});

it("shows the failure page and sets no session when the state or nonce check is refused", async () => {
  cookiesByName();
  vi.mocked(googleComplete).mockRejectedValueOnce(
    apiError(400, "Google identity could not be verified")
  );
  const response = await GET(new NextRequest(CALLBACK));
  expect(redirectTarget(response).pathname).toBe("/google/sign-in-failed");
  expect(googleFinish).not.toHaveBeenCalled();
  expect(writeSessionCookie).not.toHaveBeenCalled();
});

it("sets no session when finishing is refused", async () => {
  cookiesByName();
  vi.mocked(googleFinish).mockRejectedValueOnce(
    apiError(403, "Account unavailable")
  );
  const response = await GET(new NextRequest(CALLBACK));
  expect(redirectTarget(response).pathname).toBe("/google/sign-in-failed");
  expect(writeSessionCookie).not.toHaveBeenCalled();
});

it("sends a missing browser cookie to the expired page, unreported", async () => {
  mockCookies.get.mockReturnValue(undefined);
  const response = await GET(new NextRequest(CALLBACK));
  const target = redirectTarget(response);
  expect(target.origin + target.pathname).toBe(
    "https://auth.staging.barrels.gd/google/sign-in-failed"
  );
  expect(target.searchParams.get("reason")).toBe("expired");
  expect(googleComplete).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  expectBindingCleared();
});

it("sends access_denied to the cancelled page, even without the cookie", async () => {
  mockCookies.get.mockReturnValue(undefined);
  const response = await GET(
    new NextRequest(
      "http://0.0.0.0:3000/google/callback?error=access_denied&state=state"
    )
  );
  expect(redirectTarget(response).searchParams.get("reason")).toBe("cancelled");
  expect(googleComplete).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  expectBindingCleared();
});

it("sends a callback with no code to the cancelled page", async () => {
  const response = await GET(
    new NextRequest("http://0.0.0.0:3000/google/callback?state=state")
  );
  expect(redirectTarget(response).searchParams.get("reason")).toBe("cancelled");
  expect(googleComplete).not.toHaveBeenCalled();
});

it("sends a callback with no state to the generic page", async () => {
  const response = await GET(
    new NextRequest("http://0.0.0.0:3000/google/callback?code=code")
  );
  expect(redirectTarget(response).searchParams.get("reason")).toBe("failed");
});

it.each([
  [
    403,
    "Use verified email/password; Google must manage this email domain.",
    "domain",
  ],
  [
    403,
    "Google email does not match this account. Verify the current email first.",
    "mismatch",
  ],
  [400, "Google sign-in browser mismatch", "expired"],
  [400, "Link expired or already used. Request a new link.", "expired"],
  [429, "Too many sign-ups. Try again later.", "failed"],
  [400, "Google sign-in failed. Start again.", "failed"],
  [400, "Google identity could not be verified", "failed"],
])("maps API %i %s to %s, unreported", async (status, detail, reason) => {
  vi.mocked(googleComplete).mockRejectedValueOnce(apiError(status, detail));
  const response = await GET(new NextRequest(CALLBACK));
  expect(redirectTarget(response).searchParams.get("reason")).toBe(reason);
  expect(reportError).not.toHaveBeenCalled();
  expectBindingCleared();
});

it("logs one line with the reason only", async () => {
  const info = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.mocked(googleComplete).mockRejectedValueOnce(
    apiError(403, NO_ACCOUNT_DETAIL)
  );
  await GET(new NextRequest(`${CALLBACK}&error=access_denied_x`));
  const lines = info.mock.calls
    .map(([line]) => String(line))
    .filter((line) => line.startsWith("auth-google"));
  info.mockRestore();
  expect(lines).toEqual(["auth-google sign-in failed reason=no-account\n"]);
});

it("tells a person with no matching account apart, and does not report it", async () => {
  vi.mocked(googleComplete).mockRejectedValueOnce(
    apiError(403, NO_ACCOUNT_DETAIL)
  );
  const response = await GET(new NextRequest(CALLBACK));
  const target = redirectTarget(response);
  expect(target.pathname).toBe("/google/sign-in-failed");
  expect(target.searchParams.get("reason")).toBe("no-account");
  expect(reportError).not.toHaveBeenCalled();
  expectBindingCleared();
});

it("reports an unexpected server failure and still shows the page", async () => {
  const boom = apiError(500, "Internal error");
  vi.mocked(googleComplete).mockRejectedValueOnce(boom);
  const response = await GET(new NextRequest(CALLBACK));
  expect(redirectTarget(response).searchParams.get("reason")).toBe("failed");
  expect(reportError).toHaveBeenCalledWith(boom, "auth-google");
  expectBindingCleared();
});

it("reports a network or other non-API error", async () => {
  const network = new TypeError("fetch failed");
  vi.mocked(googleComplete).mockRejectedValueOnce(network);
  const response = await GET(new NextRequest(CALLBACK));
  expect(redirectTarget(response).searchParams.get("reason")).toBe("failed");
  expect(reportError).toHaveBeenCalledWith(network, "auth-google");
  expectBindingCleared();
});

it("puts only the fixed reason in the redirect, never API text or the email", async () => {
  vi.mocked(googleComplete).mockRejectedValueOnce(
    apiError(403, NO_ACCOUNT_DETAIL)
  );
  const response = await GET(new NextRequest(CALLBACK));
  const target = redirectTarget(response);
  expect([...target.searchParams.keys()]).toEqual(["reason"]);
  expect(target.href).not.toContain("activate");
  expect(target.href).not.toContain("@");
  expectBindingCleared();
});

it("offers the passkey prompt after Google sign-in, keeping the return address", async () => {
  cookiesByName("/continue?app=docs");
  passkeyUpgradeDestination.mockResolvedValueOnce(
    "/passkeys/new?returnTo=%2Fcontinue%3Fapp%3Ddocs"
  );
  const response = await GET(new NextRequest(CALLBACK));
  expect(passkeyUpgradeDestination).toHaveBeenCalledWith(
    "access-token",
    "/continue?app=docs&account=ann"
  );
  expect(response.headers.get("location")).toBe(
    "https://auth.staging.barrels.gd/passkeys/new?returnTo=%2Fcontinue%3Fapp%3Ddocs"
  );
});

it("goes straight to the return address when no offer is due (has a passkey, or declined)", async () => {
  cookiesByName("/continue?app=docs");
  const response = await GET(new NextRequest(CALLBACK));
  expect(passkeyUpgradeDestination).toHaveBeenCalledOnce();
  expect(response.headers.get("location")).toBe(
    "https://auth.staging.barrels.gd/continue?app=docs&account=ann"
  );
});

it("ignores a bare google_binding planted by a sibling subdomain (#3133)", async () => {
  mockCookies.get.mockImplementation((name?: string) =>
    name === "google_binding" ? { value: "planted" } : undefined
  );
  const response = await GET(new NextRequest(CALLBACK));
  expect(redirectTarget(response).searchParams.get("reason")).toBe("expired");
  expect(googleComplete).not.toHaveBeenCalled();
});

it("ignores a bare google_return planted by a sibling subdomain (#3133)", async () => {
  mockCookies.get.mockImplementation((name?: string) => {
    if (name === "__Host-google_binding") return { value: "binding" };
    return name === "google_return"
      ? { value: "/continue?app=docs" }
      : undefined;
  });
  const response = await GET(new NextRequest(CALLBACK));
  expect(response.headers.get("location")).toBe(
    "https://auth.staging.barrels.gd/"
  );
});
