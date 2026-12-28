import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { publicApps } from "./app-catalogue";
import {
  isStagingAddress,
  isTestCopy,
  sameEnvironment,
  withStagingAddresses,
} from "./staging-address";

const STAGING_NAMES = new Set<string>(
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../scripts/production/cloudflare-hosts.json",
        import.meta.url
      ),
      "utf8"
    )
  ).extraStaging
);

describe("isTestCopy", () => {
  it("is true on every named branch but main", () => {
    expect(["staging", "dev", "a/b"].every(isTestCopy)).toBe(true);
    expect(["main", "", undefined].some(isTestCopy)).toBe(false);
  });
});

describe("withStagingAddresses", () => {
  it.each([
    ["https://events.barrels.gd", "https://events.staging.barrels.gd"],
    [
      "https://bookings.barrels.gd/studio/signup?a=1",
      "https://bookings.staging.barrels.gd/studio/signup?a=1",
    ],
    ["https://barrels.gd/terms", "https://barrels.staging.barrels.gd/terms"],
    ["https://www.barrels.gd/", "https://barrels.staging.barrels.gd/"],
    ["https://babydollbeautybar.com/", "https://babydoll.staging.barrels.gd/"],
    [
      "https://www.babydollbeautybar.com",
      "https://babydoll.staging.barrels.gd",
    ],
    ["See https://barrels.gd.", "See https://barrels.staging.barrels.gd."],
  ])("moves %s", (live, staging) => {
    expect(withStagingAddresses(live)).toBe(staging);
    expect(withStagingAddresses(staging)).toBe(staging);
  });

  it.each([
    "https://staging.barrels.gd",
    "https://status.barrels.gd/",
    "https://barrels.gd.example.com",
    "https://notbarrels.gd",
    "https://babydollbeautybar.com.example.com",
    "hello@babydollbeautybar.com",
    "https://example.com/barrels.gd",
    "support@barrels.gd",
  ])("leaves %s alone", (text) => {
    expect(withStagingAddresses(text)).toBe(text);
  });

  it("moves every app of the catalogue", () => {
    for (const { url } of publicApps())
      if (url)
        expect(isStagingAddress(withStagingAddresses(url)), url).toBe(true);
    // The homepage's staging name is the one the edge lets through.
    expect(STAGING_NAMES.has("barrels")).toBe(true);
  });
});

describe("sameEnvironment", () => {
  it("follows the site's own address", () => {
    const scan = "https://scan.barrels.gd";
    expect(sameEnvironment(scan, "https://account.staging.barrels.gd")).toBe(
      "https://scan.staging.barrels.gd"
    );
    for (const own of [
      "https://account.barrels.gd",
      "http://localhost:3018",
      "not an address",
      undefined,
    ])
      expect(sameEnvironment(scan, own)).toBe(scan);
  });
});
