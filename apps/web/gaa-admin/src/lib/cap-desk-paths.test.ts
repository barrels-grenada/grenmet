import { describe, expect, it } from "vitest";
import {
  capDeskDestination,
  capDeskHref,
  usableCapDeskUrl,
} from "./cap-desk-paths";

const DESK = "https://cap.test/desk";
const ALERT_ID = "7f3c2a1e-9b4d-4c8e-8a2f-1d2e3f4a5b6c";
const BY_IDENTIFIER_TARGET = /^\/desk\/alerts\/by-identifier\/.+$/u;

/**
 * Every retired portal page under /cap (removed in #2277), keyed by its old route
 * segments relative to /cap ("" is the board). Sample is a concrete URL for the
 * page, expected is the cap desk page that old bookmark must redirect to.
 */
const PORTAL_CAP_PAGES: Array<{
  segments: string;
  sample: string;
  expected: string;
}> = [
  { segments: "", sample: "/cap", expected: "/desk" },
  { segments: "admin/new", sample: "/cap/admin/new", expected: "/desk/new" },
  {
    segments: "admin/[id]",
    sample: `/cap/admin/${ALERT_ID}`,
    expected: `/desk/alerts/${ALERT_ID}`,
  },
  {
    segments: "alerts/[identifier]",
    sample: "/cap/alerts/CAP-2026-0001",
    expected: "/desk/alerts/by-identifier/CAP-2026-0001",
  },
  { segments: "areas", sample: "/cap/areas", expected: "/desk/areas" },
  { segments: "audit", sample: "/cap/audit", expected: "/desk/audit" },
  { segments: "feeds", sample: "/cap/feeds", expected: "/desk/feeds" },
  { segments: "import", sample: "/cap/import", expected: "/desk/import" },
  {
    segments: "integrations",
    sample: "/cap/integrations",
    expected: "/desk/integrations",
  },
  { segments: "profiles", sample: "/cap/profiles", expected: "/desk/profiles" },
  { segments: "settings", sample: "/cap/settings", expected: "/desk/settings" },
];

describe("cap-desk-paths mapping", () => {
  it.each(PORTAL_CAP_PAGES)(
    "maps /cap/$segments to a desk page",
    ({ sample, expected }) => {
      expect(capDeskDestination(sample, DESK)?.pathname).toBe(expected);
    }
  );

  it("maps every target to a real desk page (names used by the cap app)", () => {
    // Mirrors apps/web/cap/src/app/desk; the cap app's test checks these exist.
    const deskTargets = new Set([
      "/desk",
      "/desk/new",
      "/desk/alerts/[id]",
      "/desk/alerts/by-identifier/[identifier]",
      "/desk/areas",
      "/desk/audit",
      "/desk/feeds",
      "/desk/import",
      "/desk/integrations",
      "/desk/profiles",
      "/desk/settings",
    ]);
    for (const { expected } of PORTAL_CAP_PAGES) {
      const shape = expected
        .replace(ALERT_ID, "[id]")
        .replace(
          BY_IDENTIFIER_TARGET,
          "/desk/alerts/by-identifier/[identifier]"
        );
      expect(deskTargets.has(shape), expected).toBe(true);
    }
  });

  it("lowercases an upper-case alert UUID", () => {
    const upper = ALERT_ID.toUpperCase();
    expect(capDeskDestination(`/cap/admin/${upper}`, DESK)?.pathname).toBe(
      `/desk/alerts/${ALERT_ID}`
    );
  });

  it("sends a non-UUID admin id to the desk board, not a broken alert page", () => {
    expect(capDeskDestination("/cap/admin/not-a-uuid", DESK)?.pathname).toBe(
      "/desk"
    );
  });

  it("falls back to the board for an unknown cap section", () => {
    expect(capDeskDestination("/cap/statistics", DESK)?.pathname).toBe("/desk");
  });

  it("falls back to the board for a malformed encoded identifier", () => {
    expect(capDeskDestination("/cap/alerts/%E0%A4%A", DESK)?.pathname).toBe(
      "/desk"
    );
  });

  it("does not treat other portal paths as cap pages", () => {
    expect(capDeskDestination("/capture", DESK)).toBeNull();
    expect(capDeskDestination("/cap-admin/areas", DESK)).toBeNull();
    expect(capDeskDestination("/wxproducts/alerts", DESK)).toBeNull();
  });

  it("returns null when no desk URL is given", () => {
    expect(capDeskDestination("/cap/areas", undefined)).toBeNull();
  });

  it("does not double the slash when the desk URL ends with one", () => {
    expect(capDeskDestination("/cap/areas/", `${DESK}/`)?.href).toBe(
      "https://cap.test/desk/areas"
    );
  });

  it("returns a bare destination with no query (the proxy copies the query)", () => {
    expect(capDeskDestination("/cap/audit", DESK)?.search).toBe("");
  });
});

describe("capDeskHref", () => {
  it("returns the old path when no desk URL is given", () => {
    expect(capDeskHref("/cap/areas", undefined)).toBe("/cap/areas");
  });

  it("returns the desk address", () => {
    expect(capDeskHref("/cap/areas", DESK)).toBe("https://cap.test/desk/areas");
  });

  it("leaves non-cap links untouched even with a desk URL", () => {
    expect(capDeskHref("/wxproducts/alerts", DESK)).toBe("/wxproducts/alerts");
  });
});

describe("usableCapDeskUrl", () => {
  it.each(["http://localhost:3010/desk", "http://127.0.0.1:3010/desk"])(
    "drops the localhost default %s outside development",
    (url) => {
      expect(usableCapDeskUrl(url, "production")).toBeUndefined();
      expect(usableCapDeskUrl(url, "test")).toBeUndefined();
    }
  );

  it("keeps the localhost default in development", () => {
    expect(usableCapDeskUrl("http://localhost:3010/desk", "development")).toBe(
      "http://localhost:3010/desk"
    );
  });

  it("keeps a real desk address in production", () => {
    expect(usableCapDeskUrl("https://cap.barrels.gd/desk", "production")).toBe(
      "https://cap.barrels.gd/desk"
    );
    expect(
      usableCapDeskUrl("https://localhost.example.com/desk", "production")
    ).toBe("https://localhost.example.com/desk");
  });
});
