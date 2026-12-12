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
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/session", () => ({ readSessionCookie }));
vi.mock("@/lib/passkey-offer", () => ({ passkeyAvailableForSession }));
vi.mock("@/components/passkey-upgrade-prompt", () => ({
  PasskeyUpgradePrompt: () => <p>prompt</p>,
}));
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  AuthHeading: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

import AddPasskeyPage from "./page";

function visit(params: Record<string, string> = {}) {
  return AddPasskeyPage({ searchParams: Promise.resolve(params) });
}

afterEach(() => vi.resetAllMocks());

describe("/passkeys/new", () => {
  it("shows the prompt when the account may register", async () => {
    readSessionCookie.mockResolvedValue("session");
    passkeyAvailableForSession.mockResolvedValue(true);
    render(await visit());
    expect(screen.getByText("prompt")).toBeTruthy();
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
});
