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
const signedInPerson = vi.hoisted(() => vi.fn());
vi.mock("@/lib/signed-in-person", () => ({
  signedInPerson,
  whoIsSigningInPath: (returnTo: string) => `/?ask=1&returnTo=${returnTo}`,
}));
const accountPageUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/account-links", () => ({
  accountPageUrl,
  accountPageUrlFor: (account: string | null, path: string) => {
    const url = accountPageUrl(path);
    return url && `${url}?for=${account}`;
  },
}));
vi.mock("@/app/actions", () => ({ signOutThisDeviceAction: vi.fn() }));
vi.mock("./actions", () => ({ agreeAction: vi.fn() }));
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  AuthHeading: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

import { markOfSession } from "@/lib/session-mark";
import AgreePage from "./page";

afterEach(() => vi.resetAllMocks());

describe("/agree", () => {
  it("offers Agree, the two texts, deleting the account and signing out", async () => {
    readSessionCookie.mockResolvedValue("session");
    agreeDestinationForSession.mockResolvedValue("/agree");
    signedInPerson.mockResolvedValue({ email: "ann@example.com", id: "ann" });
    accountPageUrl.mockImplementation(
      (path: string) => `https://account.barrels.gd${path}`
    );
    const { container } = render(
      await AgreePage({ searchParams: Promise.resolve({}) })
    );
    expect(screen.getByRole("button", { name: "Agree" })).toBeInTheDocument();
    // Agreeing and signing out both count for the account on the screen.
    const forms = [...container.querySelectorAll("form")];
    expect(forms).toHaveLength(2);
    for (const form of forms) {
      expect(form.querySelector('input[name="account"]')).toHaveValue("ann");
    }
    expect(
      screen.getByText("You are signed in as ann@example.com.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "delete your account" })
    ).toHaveAttribute(
      "href",
      "https://account.barrels.gd/delete-account?for=ann"
    );
    expect(
      screen.getByRole("button", { name: "Sign out instead" })
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(3);
  });

  it("shows no delete link when the account host is unknown, so it cannot loop back here", async () => {
    readSessionCookie.mockResolvedValue("session");
    agreeDestinationForSession.mockResolvedValue("/agree");
    signedInPerson.mockResolvedValue({ email: "ann@example.com", id: "ann" });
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

  it("asks who is signing in when the app it leads to was for another account", async () => {
    readSessionCookie.mockResolvedValue("session");
    agreeDestinationForSession.mockResolvedValue("/agree");
    signedInPerson.mockResolvedValue({ id: "ben" });
    const returnTo = "/continue?app=a&account=ann";
    await expect(
      AgreePage({ searchParams: Promise.resolve({ returnTo }) })
    ).rejects.toThrow(`redirect:/?ask=1&returnTo=${returnTo}`);
  });

  it("names no account when the auth service can't say", async () => {
    readSessionCookie.mockResolvedValue("session");
    agreeDestinationForSession.mockResolvedValue("/agree");
    signedInPerson.mockRejectedValue(new Error("down"));
    accountPageUrl.mockImplementation(
      (path: string) => `https://account.barrels.gd${path}`
    );
    const { container } = render(
      await AgreePage({ searchParams: Promise.resolve({}) })
    );
    expect(container.querySelector('input[name="account"]')).toHaveValue("");
    expect(container.querySelector('input[name="session"]')).toHaveValue(
      markOfSession("session")
    );
    // No link to a deletion page whose account nobody could name.
    expect(
      screen.queryByRole("link", { name: "delete your account" })
    ).not.toBeInTheDocument();
  });
});
