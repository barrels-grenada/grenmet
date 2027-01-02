// @vitest-environment jsdom

import { AuthApiError } from "@barrelsgd/auth";
import { render, screen, within } from "@testing-library/react";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MENU_SWITCHES } from "@/navigation/sidebar-items";
import AdminLayout from "./layout";

const exchange = vi.hoisted(() => vi.fn());
const requestHeaders = vi.hoisted(() => ({ current: new Headers() }));
const readCookie = vi.hoisted(() => vi.fn());
const staffCheck = vi.hoisted(() => vi.fn());
const myAccess = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({
  menuRights: undefined as unknown,
  switchedOn: undefined as unknown,
}));
const askSwitches = vi.hoisted(() => vi.fn());
vi.mock("@/lib/switched-on", () => ({ switchedOn: askSwitches }));
const moved = vi.hoisted(() => vi.fn());
vi.mock("@/lib/services-moved", () => ({ servicesMoved: moved }));
vi.mock("@/lib/server-session", () => ({
  isAuthApiError: (error: unknown) => error instanceof AuthApiError,
  authApiFetch: staffCheck,
  readMyAccess: myAccess,
  readSessionCookie: readCookie,
  exchangeSessionForAccessToken: exchange,
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({ authAppUrl: "https://auth.example.com" }),
}));
vi.mock("@/components/layout/gms-admin-shell", () => ({
  GmsAdminShell: (props: {
    children: React.ReactNode;
    menuRights: unknown;
    switchedOn: unknown;
  }) => {
    shell.menuRights = props.menuRights;
    shell.switchedOn = props.switchedOn;
    return (
      <div>
        <button type="button">Notifications</button>
        {props.children}
      </div>
    );
  },
}));
vi.mock("@/components/account-changed/account-changed", () => ({
  AccountChanged: () => <p>account message</p>,
}));
vi.mock("@/components/account-changed/per-account", () => ({
  PerAccount: ({ children }: { children: React.ReactNode }) => (
    <section aria-label="per account">{children}</section>
  ),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => requestHeaders.current,
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("redirect");
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  requestHeaders.current = new Headers();
  readCookie.mockResolvedValue("admin-session");
  staffCheck.mockResolvedValue({});
  askSwitches.mockResolvedValue(new Set());
  moved.mockResolvedValue(false);
});

describe("shared staff MFA admission", () => {
  it.each(["/hr", "/wxwatch", "/wxproducts", "/salesbus"])(
    "shows actionable enrolment for %s without exposing its content",
    async (path) => {
      exchange.mockRejectedValue(
        new AuthApiError(
          403,
          "Set up two-step verification and save recovery codes in account security before using privileged staff tools"
        )
      );
      render(await AdminLayout({ children: <p>{path} private content</p> }));
      expect(
        screen.getByRole("heading", { name: "Two-step verification required" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Open account security" })
      ).toHaveAttribute("href", "https://auth.example.com/security");
      expect(
        screen.queryByText(`${path} private content`)
      ).not.toBeInTheDocument();
    }
  );
  it("offers a fresh sign-in when enrolment exists but session proof is absent", async () => {
    exchange.mockRejectedValue(
      new AuthApiError(
        403,
        "Sign in again with your authenticator or recovery code before using privileged staff tools"
      )
    );
    render(await AdminLayout({ children: <p>private content</p> }));
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/signin"
    );
  });
});

it("checks staff admission for a legacy account-session cookie", async () => {
  exchange.mockResolvedValue({
    access_token: "account-token",
    user: { email: "admin@example.com", full_name: "Admin" },
  });
  staffCheck.mockRejectedValue(
    new AuthApiError(
      403,
      "Sign in again with your authenticator or recovery code before using privileged staff tools"
    )
  );
  render(await AdminLayout({ children: <p>private legacy content</p> }));
  expect(staffCheck).toHaveBeenCalledWith("/auth/staff/me", expect.anything(), {
    method: "GET",
    accessToken: "account-token",
  });
  expect(screen.queryByText("private legacy content")).not.toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Sign in again" })
  ).toBeInTheDocument();
});

describe("the menu of the signed-in person", () => {
  const signIn = () =>
    exchange.mockResolvedValue({
      access_token: "account-token",
      user: { email: "staff@example.com", full_name: "Staff" },
    });

  it("gets Janitor for a supervisor", async () => {
    signIn();
    staffCheck.mockResolvedValue({});
    myAccess.mockResolvedValue({
      is_superuser: false,
      permission_keys: ["janitorial.view", "janitorial.shifts.manage"],
    });
    render(await AdminLayout({ children: <p>page</p> }));
    expect(shell.menuRights).toMatchObject({
      janitor: true,
      janitorProblems: true,
    });
  });

  it("has no Janitor once it has moved to Operations", async () => {
    signIn();
    moved.mockResolvedValue(true);
    myAccess.mockResolvedValue({
      is_superuser: false,
      permission_keys: ["janitorial.view"],
    });
    render(await AdminLayout({ children: <p>page</p> }));
    expect(shell.menuRights).toMatchObject({
      janitor: false,
      janitorProblems: false,
    });
  });

  it("keeps the quality rights when Janitor has moved", async () => {
    signIn();
    moved.mockResolvedValue(true);
    myAccess.mockResolvedValue({
      is_superuser: false,
      permission_keys: ["janitorial.view", "eregister.qms.read"],
    });
    render(await AdminLayout({ children: <p>page</p> }));
    expect(shell.menuRights).toMatchObject({
      janitor: false,
      qualityMetrics: true,
    });
  });

  it("asks nothing about the move for people without Janitor", async () => {
    signIn();
    myAccess.mockResolvedValue({ is_superuser: false, permission_keys: [] });
    render(await AdminLayout({ children: <p>page</p> }));
    expect(moved).not.toHaveBeenCalled();
  });

  it("has the message about another account beside the page", async () => {
    signIn();
    myAccess.mockRejectedValue(new Error("unavailable"));
    render(await AdminLayout({ children: <p>page</p> }));
    expect(screen.getByText("account message")).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "per account" })
    ).toHaveTextContent("page");
    // The bell of the person before is not left beside the question.
    expect(
      within(screen.getByRole("region", { name: "per account" })).getByRole(
        "button",
        { name: "Notifications" }
      )
    ).toBeInTheDocument();
  });

  it("gets the release switches that are on", async () => {
    signIn();
    askSwitches.mockResolvedValue(new Set(["met-shift-page"]));
    render(await AdminLayout({ children: <p>page</p> }));
    expect(askSwitches).toHaveBeenCalledWith(MENU_SWITCHES);
    expect(shell.switchedOn).toEqual(new Set(["met-shift-page"]));
  });

  it("opens the page without it when the rights cannot be read", async () => {
    signIn();
    staffCheck.mockResolvedValue({});
    myAccess.mockRejectedValue(new Error("unavailable"));
    render(await AdminLayout({ children: <p>page</p> }));
    expect(screen.getByText("page")).toBeInTheDocument();
    expect(shell.menuRights).toMatchObject({
      janitor: false,
      janitorProblems: false,
    });
  });
});

describe("signed-out visitors", () => {
  it("go to plain sign-in when no return page is known", async () => {
    readCookie.mockResolvedValue(undefined);
    await expect(AdminLayout({ children: <p>x</p> })).rejects.toThrow(
      "redirect"
    );
    expect(redirect).toHaveBeenCalledWith("/signin");
  });

  it("go back to the page they were on after signing in", async () => {
    readCookie.mockResolvedValue(undefined);
    requestHeaders.current = new Headers({ "x-return-to": "/hr/leave?week=3" });
    await expect(AdminLayout({ children: <p>x</p> })).rejects.toThrow(
      "redirect"
    );
    expect(redirect).toHaveBeenCalledWith(
      "/signin?returnTo=%2Fhr%2Fleave%3Fweek%3D3"
    );
  });
});
