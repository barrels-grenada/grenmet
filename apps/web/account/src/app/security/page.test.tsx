// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const NOT_LOADED = /Passkeys could not be loaded/u;
const EMAILED_LINK = /We email a link/u;
const UNAVAILABLE = /Security details could not be loaded/u;

const { getMyPasskeys, loadSecurity } = vi.hoisted(() => ({
  getMyPasskeys: vi.fn(),
  loadSecurity: vi.fn(),
}));

vi.mock("@/env", () => ({
  env: { ACCOUNT_APP_URL: "https://account.test" },
}));
vi.mock("@/lib/passkeys-api", () => ({ getMyPasskeys }));
vi.mock("@/components/passkeys/passkeys-section", () => ({
  PasskeysSection: ({ addUrl }: { addUrl: string }) => (
    <a href={addUrl}>Add a passkey</a>
  ),
}));

vi.mock("@/components/account-launcher", () => ({
  AccountLauncher: () => null,
}));
vi.mock("./actions", () => ({ loadSecurity }));
vi.mock("./two-step-settings", () => ({ TwoStepSettings: () => null }));
vi.mock("./email-change-settings", () => ({
  EmailChangeSettings: () => null,
}));
vi.mock("@/components/account-page", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/account-page")
  >("@/components/account-page");
  return {
    AccountPage: ({
      children,
      securitySection,
      title,
    }: {
      children: React.ReactNode;
      securitySection?: "security" | "password" | "sessions";
      title: string;
    }) => (
      <main>
        <h1>{title}</h1>
        {securitySection ? (
          <actual.SecurityNav current={securitySection} />
        ) : null}
        {children}
      </main>
    ),
  };
});
vi.mock("@/lib/session", () => ({
  requireSessionDetails: vi.fn(async () => ({
    session: { id: "session-1", mfa_verified_at: null },
    user: { email: "person@example.test", id: "ann" },
  })),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/auth-links", () => ({
  authPageUrl: (path: string) => `http://auth.test${path}`,
}));

import SecurityPage from "./page";

const SECURITY = {
  authenticator_storage_ready: true,
  current_session_mfa_verified: false,
  email_verified: true,
  google_configured: true,
  google_linked: false,
  has_password: true,
  password_changed_at: "2026-11-01T10:00:00Z",
  privileged_mfa_enforced: false,
  privileged_mfa_required: false,
  recovery_codes_remaining: 0,
  sessions: [],
  totp_enabled: false,
};

async function renderSecurity(notice?: string) {
  render(
    await SecurityPage({
      searchParams: Promise.resolve(notice === undefined ? {} : { notice }),
    })
  );
}

describe("security page", () => {
  beforeEach(() => {
    loadSecurity.mockResolvedValue(SECURITY);
    getMyPasskeys.mockResolvedValue({ status: "off" });
  });

  it("hides the Passkeys section when the passkeys flag is off", async () => {
    await renderSecurity();

    expect(
      screen.queryByRole("region", { name: "Passkeys" })
    ).not.toBeInTheDocument();
  });

  it("shows the Passkeys section with an add link back to this page", async () => {
    getMyPasskeys.mockResolvedValue({ status: "ok", passkeys: [] });
    await renderSecurity();

    expect(screen.getByRole("region", { name: "Passkeys" })).toBeVisible();
    const href = screen.getByRole("link", { name: "Add a passkey" });
    const url = new URL(href.getAttribute("href") ?? "");
    expect(url.origin + url.pathname).toBe("http://auth.test/passkeys/new");
    expect(url.searchParams.get("returnTo")).toBe(
      "https://account.test/security"
    );
  });

  it("says passkeys could not be loaded when the read fails", async () => {
    getMyPasskeys.mockResolvedValue({ status: "error", error: new Error("x") });
    await renderSecurity();

    expect(screen.getByText(NOT_LOADED)).toBeVisible();
  });

  it("renders the three security sections with their status", async () => {
    await renderSecurity();

    expect(
      screen.getByRole("heading", { level: 1, name: "Security" })
    ).toBeVisible();
    expect(
      screen.getByRole("region", { name: "Two-step verification" })
    ).toBeVisible();
    expect(
      screen.getByRole("region", { name: "Sign-in methods" })
    ).toBeVisible();
    expect(screen.getByText("Verified")).toBeVisible();
    expect(screen.getByText("Set")).toBeVisible();
  });

  it("offers Add a password on this host, with no email link, when there is none", async () => {
    loadSecurity.mockResolvedValue({
      ...SECURITY,
      has_password: false,
      password_changed_at: null,
    });
    await renderSecurity();

    expect(
      screen.getByRole("link", { name: "Add a password" })
    ).toHaveAttribute("href", "/security/password");
    expect(screen.getByText("Not set")).toBeVisible();
    expect(screen.queryByText(EMAILED_LINK)).not.toBeInTheDocument();
  });

  it("keeps the account's own pages on this host and sends sign-in flows to auth", async () => {
    await renderSecurity();

    expect(screen.getByRole("link", { name: "Change" })).toHaveAttribute(
      "href",
      "/security/password"
    );
    expect(screen.getByRole("link", { name: "Password" })).toHaveAttribute(
      "href",
      "/security/password"
    );
    expect(screen.getByRole("link", { name: "Your devices" })).toHaveAttribute(
      "href",
      "/security/sessions"
    );
    expect(screen.getByRole("link", { name: "Connect" })).toHaveAttribute(
      "href",
      "http://auth.test/google/start"
    );
  });

  it("asks staff for a fresh sign-in that ends every session when this one lacks the authenticator check", async () => {
    loadSecurity.mockResolvedValue({
      ...SECURITY,
      current_session_mfa_verified: false,
      privileged_mfa_enforced: true,
      privileged_mfa_required: true,
      totp_enabled: true,
    });
    await renderSecurity();

    // A plain /auth/start link would hand the same session back (#2366).
    expect(
      screen.queryByRole("link", { name: "Sign in again with your code" })
    ).not.toBeInTheDocument();
    const form = screen
      .getByRole("button", { name: "Sign in again with your code" })
      .closest("form");
    expect(form).toHaveAttribute("action", "/auth/reauth");
    expect(form).toHaveFormValues({ account: "ann", returnTo: "/security" });
  });

  it("says so when the security details cannot be loaded", async () => {
    loadSecurity.mockRejectedValue(new Error("down"));
    await renderSecurity();

    expect(screen.getByText(UNAVAILABLE)).toBeVisible();
  });

  it("says the sign-out everywhere failed after a failed fresh sign-in", async () => {
    await renderSecurity("sign-out-failed");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not sign you out everywhere. Try again."
    );
  });

  it("shows no notice for an unknown code", async () => {
    await renderSecurity("constructor");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says what changed after an email change, without asking to verify again", async () => {
    await renderSecurity("email-changed");
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("Your email was changed");
    expect(notice).not.toHaveTextContent("Verify");
  });
});
