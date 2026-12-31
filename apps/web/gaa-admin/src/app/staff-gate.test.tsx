// @vitest-environment jsdom

import { AuthApiError } from "@barrelsgd/auth";
import { render, screen } from "@testing-library/react";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminLayout from "./(admin)/layout";
import DocsLayout from "./(docs)/layout";

// Both frames of the app sit behind the same gate; each is held to it here.

const exchange = vi.hoisted(() => vi.fn());
const readCookie = vi.hoisted(() => vi.fn());
const staffCheck = vi.hoisted(() => vi.fn());
const requestHeaders = vi.hoisted(() => ({ current: new Headers() }));
const searchIndex = vi.hoisted(() => vi.fn(() => []));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server-session", () => ({
  isAuthApiError: (error: unknown) => error instanceof AuthApiError,
  authApiFetch: staffCheck,
  readMyAccess: async () => ({ is_superuser: false, permission_keys: [] }),
  readSessionCookie: readCookie,
  exchangeSessionForAccessToken: exchange,
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({ authAppUrl: "https://auth.example.com" }),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/docs/search-index", () => ({ docsSearchIndex: searchIndex }));
vi.mock("@/components/layout/gms-admin-shell", () => ({
  GmsAdminShell: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@/components/docs/docs-shell", () => ({
  DocsShell: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("next/headers", () => ({
  headers: async () => requestHeaders.current,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: vi.fn(() => {
    throw new Error("redirect");
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  requestHeaders.current = new Headers({ "x-return-to": "/docs/objectives" });
  readCookie.mockResolvedValue("staff-session");
  exchange.mockResolvedValue({
    access_token: "token",
    user: { id: "u1", email: "staff@example.com", full_name: "Staff" },
  });
  staffCheck.mockResolvedValue({});
});

const SIGN_IN = "/signin?returnTo=%2Fdocs%2Fobjectives";

describe.each([
  ["portal", AdminLayout],
  ["documentation", DocsLayout],
])("the staff gate of the %s layout", (_name, Layout) => {
  const open = () => Layout({ children: <p>private content</p> });

  async function expectSentToSignIn() {
    await expect(open()).rejects.toThrow("redirect");
    expect(redirect).toHaveBeenCalledWith(SIGN_IN);
    expect(searchIndex).not.toHaveBeenCalled();
  }

  it("redirects without a session", async () => {
    readCookie.mockResolvedValue(undefined);
    await expectSentToSignIn();
    expect(exchange).not.toHaveBeenCalled();
  });

  it("redirects when the session has expired", async () => {
    exchange.mockRejectedValue(new AuthApiError(401, "Session expired"));
    await expectSentToSignIn();
  });

  it("redirects a signed-in account that is not staff (403)", async () => {
    staffCheck.mockRejectedValue(
      new AuthApiError(403, "Staff access required")
    );
    await expectSentToSignIn();
  });

  it.each([
    "Set up two-step verification and save recovery codes",
    "Sign in again with your authenticator or recovery code",
  ])("shows the two-step message and no content: %s", async (detail) => {
    staffCheck.mockRejectedValue(new AuthApiError(403, detail));
    render(await open());
    expect(
      screen.getByRole("heading", { name: "Two-step verification required" })
    ).toBeInTheDocument();
    expect(screen.queryByText("private content")).not.toBeInTheDocument();
    expect(searchIndex).not.toHaveBeenCalled();
  });

  it("admits a staff member", async () => {
    render(await open());
    expect(screen.getByText("private content")).toBeInTheDocument();
    expect(staffCheck).toHaveBeenCalledWith(
      "/auth/staff/me",
      expect.anything(),
      { method: "GET", accessToken: "token" }
    );
  });
});
