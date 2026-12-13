// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  })
);
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/cache", () => ({ unstable_noStore: () => undefined }));
const readSessionCookie = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ readSessionCookie }));
const agreeDestinationForSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/terms-api", () => ({
  AGREE_PATH: "/agree",
  agreeDestinationForSession,
}));
const accountPageUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/account-links", () => ({ accountPageUrl }));
vi.mock("@/app/actions", () => ({ signOutAction: vi.fn() }));
vi.mock("./actions", () => ({ agreeAction: vi.fn() }));
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  AuthHeading: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

import AgreePage from "./page";

afterEach(() => vi.resetAllMocks());

describe("/agree", () => {
  it("offers Agree, the two texts, deleting the account and signing out", async () => {
    readSessionCookie.mockResolvedValue("session");
    agreeDestinationForSession.mockResolvedValue("/agree");
    accountPageUrl.mockImplementation(
      (path: string) => `https://account.barrels.gd${path}`
    );
    render(await AgreePage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("button", { name: "Agree" })).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "delete your account" })
    ).toHaveAttribute("href", "https://account.barrels.gd/delete-account");
    expect(
      screen.getByRole("button", { name: "Sign out instead" })
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(3);
  });

  it("shows no delete link when the account host is unknown, so it cannot loop back here", async () => {
    readSessionCookie.mockResolvedValue("session");
    agreeDestinationForSession.mockResolvedValue("/agree");
    accountPageUrl.mockReturnValue(null);
    render(await AgreePage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.queryByRole("link", { name: "delete your account" })
    ).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Sign out instead" })
    ).toBeInTheDocument();
  });

  it("carries on at once when the account already agreed", async () => {
    readSessionCookie.mockResolvedValue("session");
    agreeDestinationForSession.mockResolvedValue(null);
    await expect(
      AgreePage({ searchParams: Promise.resolve({ returnTo: "/x" }) })
    ).rejects.toThrow("redirect:/x");
  });

  it("asks a signed-out visitor to sign in first", async () => {
    readSessionCookie.mockResolvedValue(null);
    await expect(
      AgreePage({ searchParams: Promise.resolve({}) })
    ).rejects.toThrow("redirect:/?returnTo=");
  });
});
