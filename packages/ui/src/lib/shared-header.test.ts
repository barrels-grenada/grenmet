import {
  headerBrandText,
  renderSharedHeaderHtml,
} from "@barrelsgd/ui/lib/shared-header";
import { describe, expect, it } from "vitest";

describe("headerBrandText (ADR-0087 naming)", () => {
  it("says Barrels on barrels.gd and on the account only", () => {
    expect(headerBrandText({ kind: "barrels" }).label).toBe("Barrels");
    expect(headerBrandText({ kind: "account" })).toMatchObject({
      label: "Barrels account",
      name: "account",
      showLockup: true,
    });
  });

  it("shows an app's own name with a from Barrels line, never Barrels X", () => {
    const text = headerBrandText({ appName: "Bookings", kind: "app" });
    expect(text).toMatchObject({
      caption: "from Barrels",
      name: "Bookings",
      showLockup: false,
    });
    expect(text.label).toBe("Bookings, from Barrels");
  });
});

describe("renderSharedHeaderHtml", () => {
  const html = renderSharedHeaderHtml({
    accountHref: "https://account.test",
    apps: [
      {
        iconHtml: "<svg></svg>",
        name: "Weather <b>",
        url: "https://weather.test",
      },
    ],
    brand: { kind: "barrels" },
    homeHref: "/",
    signInHref: "https://auth.test",
  });

  it("draws the mark, the wordmark, a no-script app grid and Sign in", () => {
    expect(html).toContain('<header class="site-header shared-header">');
    expect(html).toContain('aria-label="Barrels"');
    expect(html).toContain('<span class="wordmark">Barrels</span>');
    expect(html).toContain("<details");
    expect(html).toContain(
      'data-account="https://account.test" href="https://auth.test">Sign in</a>'
    );
  });

  it("shows each app's picture beside its name", () => {
    expect(html).toContain(
      '<a href="https://weather.test"><svg></svg><span>Weather'
    );
  });

  it("escapes app names", () => {
    expect(html).toContain("Weather &lt;b&gt;");
    expect(html).not.toContain("<b>");
  });
});
