// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SiteFooter } from "./site-footer";

vi.mock("@barrelsgd/ui/components/consent-prompt", () => ({
  PrivacyChoicesButton: () => <button type="button">Privacy choices</button>,
}));

const INDEPENDENCE = /independent Barrels Grenada project/u;

describe("elections SiteFooter", () => {
  it("keeps the independence line and links the contact page, not the mailbox", () => {
    render(<SiteFooter />);
    expect(screen.getByText(INDEPENDENCE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contact us" })).toHaveAttribute(
      "href",
      "https://barrels.gd/contact/"
    );
    expect(screen.queryByText("support@barrels.gd")).toBeNull();
  });

  it("gives the footer links and the evidence marks a 44 px tap box", () => {
    render(<SiteFooter />);
    for (const name of [
      "Learning guides",
      "Search the site",
      "Sources and methods",
      "Contact us",
    ]) {
      expect(screen.getByRole("link", { name })).toHaveClass("min-h-11");
    }
    expect(screen.getByText("Evidence marks")).toHaveClass("min-h-11");
  });
});
