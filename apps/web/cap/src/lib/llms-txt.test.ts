import { describe, expect, it } from "vitest";
import { buildLlmsText } from "./llms-txt";
import { buildSitemap } from "./sitemap";

const SITE = "https://alerts.weather.gd";
const alert = {
  identifier: "GD-2026-11-28-01",
  headline: "Small craft advisory",
  sent: "2026-11-28T10:00:00-04:00",
  areas: ["Grenada coastal waters"],
};

describe("cap llms.txt", () => {
  it("links every page the sitemap lists", () => {
    const text = buildLlmsText(SITE, { active: [alert], past: [] });
    expect(text.startsWith("# Grenada weather alerts\n\n> ")).toBe(true);
    for (const { url } of buildSitemap(SITE, [alert.identifier])) {
      expect(text).toContain(`(${url})`);
    }
  });

  it("gives an alert its headline, issue time and areas", () => {
    const text = buildLlmsText(SITE, { active: [alert], past: [] });
    expect(text).toContain(
      "- [Small craft advisory](https://alerts.weather.gd/alerts/GD-2026-11-28-01): Issued 2026-11-28T10:00:00-04:00. Grenada coastal waters"
    );
  });

  it("names an alert that starts later apart from those in force, with its start", () => {
    const later = {
      ...alert,
      effective: "2026-11-28T22:00:00Z",
      startsLater: true,
    };
    const text = buildLlmsText(SITE, { active: [], later: [later], past: [] });
    const [, section] = text.split("## Alerts that start later");
    expect(section).toContain(
      "Issued 2026-11-28T10:00:00-04:00. Starts 2026-11-28T22:00:00Z. Grenada coastal waters"
    );
    expect(buildLlmsText(SITE, { active: [alert], past: [] })).not.toContain(
      "start later"
    );
  });

  it("gives the warning's effective time and the expected beginning of the hazard", () => {
    const effective = "2026-11-28T14:00:00Z";
    const expectedFrom = "2026-11-28T22:00:00Z";
    const text = buildLlmsText(SITE, {
      active: [{ ...alert, effective, expectedFrom }],
      past: [],
    });
    expect(text).toContain(
      `Warning valid from ${effective}. Weather expected from ${expectedFrom}.`
    );
  });

  it("says of an All Clear that it warns of nothing, in every list", () => {
    const clear = { ...alert, level: "all-clear" as const };
    for (const lists of [
      { active: [clear], past: [] },
      { active: [], later: [clear], past: [] },
      { active: [], past: [clear] },
    ]) {
      expect(buildLlmsText(SITE, lists)).toContain(
        "All clear: it warns of nothing. Issued 2026-11-28T10:00:00-04:00."
      );
    }
    expect(buildLlmsText(SITE, { active: [alert], past: [] })).not.toContain(
      "All clear"
    );
  });

  it("says when no alert is in force, and never says so when the feed failed", () => {
    expect(buildLlmsText(SITE, { active: [], past: [] })).toContain(
      "No alert is in force right now."
    );
    const failed = buildLlmsText(SITE, { active: null, past: null });
    expect(failed).toContain("could not be read");
    expect(failed).not.toContain("No alert is in force");
  });

  it("never says no alert is in force from an out-of-date feed copy", () => {
    const text = buildLlmsText(SITE, {
      active: [],
      activeStale: true,
      past: [],
    });
    expect(text).not.toContain("No alert is in force");
    expect(text).toContain("may be out of date");
  });

  it("lists an alert once even when it is in both feeds, like the sitemap", () => {
    const text = buildLlmsText(SITE, { active: [alert], past: [alert] });
    expect(text.split(alert.identifier).length - 1).toBe(1);
  });

  it("never links the staff desk", () => {
    expect(
      buildLlmsText(SITE, { active: [alert], past: [alert] })
    ).not.toContain("/desk");
  });
});
