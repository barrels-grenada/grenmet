// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  })
);
const readSessionCookie = vi.hoisted(() => vi.fn());
const passkeyAvailableForSession = vi.hoisted(() => vi.fn());
const signedInPerson = vi.hoisted(() => vi.fn());
vi.mock("@/lib/signed-in-person", () => ({
  signedInPerson,
  whoIsSigningInPath: (returnTo: string) => `/?ask=1&returnTo=${returnTo}`,
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/session", () => ({ readSessionCookie }));
vi.mock("@/lib/passkey-offer", () => ({ passkeyAvailableForSession }));
vi.mock("@/components/passkey-upgrade-prompt", () => ({
  PasskeyUpgradePrompt: ({ account }: { account: string }) => (
    <p>prompt for {account}</p>
  ),
}));
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  AuthHeading: ({
    children,
    title,
  }: {
    children?: React.ReactNode;
    title: string;
  }) => (
    <>
      <h1>{title}</h1>
      <p>{children}</p>
    </>
  ),
}));

import AddPasskeyPage from "./page";

function visit(params: Record<string, string> = {}) {
  return AddPasskeyPage({ searchParams: Promise.resolve(params) });
}

afterEach(() => vi.resetAllMocks());

describe("/passkeys/new", () => {
  it("shows the prompt, and whose account it is for", async () => {
    signedInPerson.mockResolvedValue({ email: "ann@example.com", id: "ann" });
    readSessionCookie.mockResolvedValue("session");
    passkeyAvailableForSession.mockResolvedValue(true);
    render(await visit());
    expect(screen.getByText("prompt for ann")).toBeTruthy();
    expect(screen.getByText("ann@example.com")).toBeTruthy();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("goes on to the safe returnTo when passkeys are unavailable", async () => {
    readSessionCookie.mockResolvedValue("session");
    passkeyAvailableForSession.mockResolvedValue(false);
    await expect(visit({ returnTo: "/continue?app=x" })).rejects.toThrow(
      "redirect:/continue?app=x"
    );
  });

  it("goes to / when unavailable and returnTo is unsafe or missing", async () => {
    readSessionCookie.mockResolvedValue("session");
    passkeyAvailableForSession.mockResolvedValue(false);
    await expect(visit({ returnTo: "https://evil.example" })).rejects.toThrow(
      "redirect:/"
    );
    await expect(visit()).rejects.toThrow("redirect:/");
  });

  it("sends a signed-out visitor to sign in without checking availability", async () => {
    readSessionCookie.mockResolvedValue(null);
    await expect(visit()).rejects.toThrow("redirect:");
    expect(passkeyAvailableForSession).not.toHaveBeenCalled();
  });

  it("asks who is signing in when the app it leads to was for another account", async () => {
    readSessionCookie.mockResolvedValue("session");
    passkeyAvailableForSession.mockResolvedValue(true);
    signedInPerson.mockResolvedValue({ email: "ben@example.com", id: "ben" });
    await expect(
      visit({ returnTo: "/continue?app=a&account=ann" })
    ).rejects.toThrow("redirect:/?ask=1&returnTo=/passkeys/new?returnTo=");
  });

  it("goes on when the account can't be read", async () => {
    readSessionCookie.mockResolvedValue("session");
    passkeyAvailableForSession.mockResolvedValue(true);
    signedInPerson.mockRejectedValue(new Error("down"));
    await expect(visit({ returnTo: "/continue?app=x" })).rejects.toThrow(
      "redirect:/continue?app=x"
    );
  });
});
