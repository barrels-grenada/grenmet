// @vitest-environment jsdom

import { AuthApiError } from "@barrelsgd/auth";
import { render, screen } from "@testing-library/react";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminLayout from "./layout";

const exchange = vi.hoisted(() => vi.fn());
const requestHeaders = vi.hoisted(() => ({ current: new Headers() }));
const readCookie = vi.hoisted(() => vi.fn());
const staffCheck = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ menuRights: undefined as unknown }));
vi.mock("@/lib/server-session", () => ({
  isAuthApiError: (error: unknown) => error instanceof AuthApiError,
  authApiFetch: staffCheck,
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
  }) => {
    shell.menuRights = props.menuRights;
    return <div>{props.children}</div>;
  },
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
    staffCheck.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/auth/access/me"
          ? {
              is_superuser: false,
              permission_keys: ["janitorial.view", "janitorial.shifts.manage"],
            }
          : {}
      )
    );
    render(await AdminLayout({ children: <p>page</p> }));
    expect(shell.menuRights).toEqual({ janitor: true, janitorProblems: true });
  });

  it("opens the page without it when the rights cannot be read", async () => {
    signIn();
    staffCheck.mockImplementation((path: string) =>
      path === "/auth/access/me"
        ? Promise.reject(new Error("unavailable"))
        : Promise.resolve({})
    );
    render(await AdminLayout({ children: <p>page</p> }));
    expect(screen.getByText("page")).toBeInTheDocument();
    expect(shell.menuRights).toEqual({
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
