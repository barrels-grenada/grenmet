import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Footer } from "./Footer";

const SUPPORT_TAP_BOX = /min-h-11[^>]*href="https:\/\/barrels\.gd\/contact\/"/u;

vi.mock("@barrelsgd/ui/components/consent-prompt", () => ({
  PrivacyChoicesButton: () => null,
}));

describe("docs Footer", () => {
  it("links the Barrels contact page in the small print", () => {
    const html = renderToStaticMarkup(<Footer year={2026} />);
    expect(html).toContain('href="https://barrels.gd/contact/"');
    expect(html).not.toContain("support@barrels.gd");
    expect(html).toContain(">Contact support</a>");
  });

  it("gives small-print links a 44 px minimum tap box", () => {
    const html = renderToStaticMarkup(<Footer year={2026} />);
    expect(html).toMatch(SUPPORT_TAP_BOX);
  });

  it("shows the year of the build, not of the visitor's clock", () => {
    vi.useFakeTimers({ now: new Date("2027-01-01T12:00:00Z") });
    try {
      const html = renderToStaticMarkup(<Footer year={2026} />);
      expect(html).toContain("Copyright 2026.");
    } finally {
      vi.useRealTimers();
    }
  });
});
