// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GoogleSignInLink } from "./sign-in-options";

// Marks client-routed links so a test can tell them from full-page links.
vi.mock("next/link", () => ({
  default: ({
    children,
    ...props
  }: { children: React.ReactNode } & React.ComponentProps<"a">) => (
    <a data-next-link="" {...props}>
      {children}
    </a>
  ),
}));

const AGREEMENT_TEXT = /By continuing, you agree to the/u;
const TERMS_LINK = /^Terms/u;
const PRIVACY_LINK = /^Privacy Notice/u;

describe("GoogleSignInLink", () => {
  it("is a full-page link to the Google start route", () => {
    render(<GoogleSignInLink returnTo="/continue" />);

    const link = screen.getByRole("link", {
      name: "Continue with Google",
    });
    expect(link.getAttribute("href")).toContain("/google/start");
    // The start route redirects off-origin; a client fetch of it is blocked.
    expect(link.hasAttribute("data-next-link")).toBe(false);
  });

  it("shows the agreement line, with the Terms and Privacy links, above the Google link", () => {
    render(<GoogleSignInLink returnTo="/continue" />);

    const line = screen.getByText(AGREEMENT_TEXT);
    const google = screen.getByRole("link", { name: "Continue with Google" });
    expect(
      within(line).getByRole("link", { name: TERMS_LINK })
    ).toHaveAttribute("href", "https://barrels.gd/terms");
    expect(
      within(line).getByRole("link", { name: PRIVACY_LINK })
    ).toHaveAttribute("href", "https://barrels.gd/privacy");
    // The Google link comes after the line (the line does not contain it).
    expect(line.compareDocumentPosition(google)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });
});
