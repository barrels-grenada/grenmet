// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn(), report: vi.fn() }));

class FakeAuthApiError extends Error {
  status: number;
  detail: string;
  constructor(status: number, detail = "") {
    super(String(status));
    this.status = status;
    this.detail = detail;
  }
}

const NO_AUTHENTICATOR_CHECK =
  "Sign in again with your authenticator or recovery code before using privileged staff tools";
const NO_AUTHENTICATOR =
  "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)";

vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) => error instanceof FakeAuthApiError,
}));
vi.mock("@/components/account-page", () => ({
  AccountPage: ({
    children,
    title,
  }: {
    children: React.ReactNode;
    title: string;
  }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "token", userId: "ann" })),
}));
vi.mock("@/lib/notification-preferences-api", () => ({
  getMyNotificationPreferences: mocks.load,
}));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock(
  "@/components/notification-preferences/notification-preferences-panel",
  () => ({
    NotificationPreferencesPanel: ({
      initialPreferences,
    }: {
      initialPreferences: { label: string }[];
    }) => (
      <ul>
        {initialPreferences.map((row) => (
          <li key={row.label}>{row.label}</li>
        ))}
      </ul>
    ),
  })
);

import NotificationPreferencesPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("NotificationPreferencesPage", () => {
  it("reads the choices on the server and hands them to the panel", async () => {
    mocks.load.mockResolvedValue([{ label: "Tickets issued" }]);
    render(
      await NotificationPreferencesPage({ searchParams: Promise.resolve({}) })
    );
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Notification preferences",
      })
    ).toBeInTheDocument();
    expect(screen.getByText("Tickets issued")).toBeInTheDocument();
    expect(mocks.load).toHaveBeenCalledWith("token");
  });

  it("offers a fresh sign-in after an ended session and reports nothing", async () => {
    mocks.load.mockRejectedValue(new FakeAuthApiError(401));
    render(
      await NotificationPreferencesPage({ searchParams: Promise.resolve({}) })
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "could not be opened with this sign-in"
    );
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/auth/start?returnTo=%2Fnotifications"
    );
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("sends staff without the authenticator check through a sign-in that ends every session", async () => {
    // /auth/start would reuse the auth.barrels.gd session, which lacks the
    // check, so the person would loop back to this refusal (#2366).
    mocks.load.mockRejectedValue(
      new FakeAuthApiError(403, NO_AUTHENTICATOR_CHECK)
    );
    render(
      await NotificationPreferencesPage({ searchParams: Promise.resolve({}) })
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Sign in again with your authenticator"
    );
    expect(
      screen.queryByRole("link", { name: "Sign in again" })
    ).not.toBeInTheDocument();
    const button = screen.getByRole("button", {
      name: "Sign in again with your authenticator",
    });
    const form = button.closest("form");
    expect(form).toHaveAttribute("action", "/auth/reauth");
    expect(form).toHaveAttribute("method", "post");
    expect(form).toHaveFormValues({
      account: "ann",
      returnTo: "/notifications",
    });
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("sends staff without an authenticator to set one up", async () => {
    mocks.load.mockRejectedValue(new FakeAuthApiError(403, NO_AUTHENTICATOR));
    render(
      await NotificationPreferencesPage({ searchParams: Promise.resolve({}) })
    );
    expect(
      screen.getByRole("link", { name: "Set up two-step verification" })
    ).toHaveAttribute("href", "/security");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("reports a server failure", async () => {
    mocks.load.mockRejectedValue(new Error("down"));
    render(
      await NotificationPreferencesPage({ searchParams: Promise.resolve({}) })
    );
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(mocks.report).toHaveBeenCalledWith(
      expect.any(Error),
      "account-notification-preferences"
    );
  });

  it("says the sign-out everywhere failed after a failed fresh sign-in", async () => {
    mocks.load.mockResolvedValue([]);
    render(
      await NotificationPreferencesPage({
        searchParams: Promise.resolve({ notice: "sign-out-failed" }),
      })
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not sign you out everywhere. Try again."
    );
  });

  it("shows nothing for an unknown notice", async () => {
    mocks.load.mockResolvedValue([]);
    render(
      await NotificationPreferencesPage({
        searchParams: Promise.resolve({ notice: "constructor" }),
      })
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
