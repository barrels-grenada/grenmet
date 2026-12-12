// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgreementLine } from "./agreement-line";

const SENTENCE_START = /By continuing, you agree to the/u;
const TERMS_LINK = /^Terms/u;
const PRIVACY_LINK = /^Privacy Notice/u;
const NEW_TAB = /\(opens in a new tab\)$/u;
const BY_CONTINUING = /By continuing/u;

describe("AgreementLine", () => {
  it("says continuing is the agreement and links the Terms and the Privacy Notice", () => {
    render(<AgreementLine />);
    expect(screen.getByText(SENTENCE_START)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: TERMS_LINK }).getAttribute("href")
    ).toBe("https://barrels.gd/terms");
    expect(
      screen.getByRole("link", { name: PRIVACY_LINK }).getAttribute("href")
    ).toBe("https://barrels.gd/privacy");
  });

  it("makes the links accessible: not colour alone, safe and announced as new tabs", () => {
    render(<AgreementLine />);
    for (const link of screen.getAllByRole("link")) {
      // Underlined so the links do not depend on colour; readable-size text, no text-xs.
      expect(link.className).toContain("underline");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link).toHaveAccessibleName(NEW_TAB);
    }
    const line = screen.getByText(BY_CONTINUING);
    expect(line.className).toContain("text-body-sm");
    expect(line.className).not.toContain("text-xs");
    // Contrast comes from the shared foreground/muted tokens, never a hard-coded tint.
    expect(line.className).toContain("text-muted-foreground");
  });
});
