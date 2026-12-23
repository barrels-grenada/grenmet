import { describe, expect, it } from "vitest";
import { recognizeLink, sitePath } from "./link-recognition";

const ID = "0b8f6d2e-3c1a-4f5b-9d7e-1a2b3c4d5e6f";

describe("sitePath", () => {
  it("reads a path on the site", () => {
    expect(sitePath("/alerts")).toBe("/alerts");
    expect(sitePath("  /alerts/?x=1#top ")).toBe("/alerts");
  });

  it("reads a full address on each GMS host", () => {
    for (const host of [
      "weather.barrels.gd",
      "weather.staging.barrels.gd",
      "weather.gd",
      "www.weather.gd",
    ]) {
      expect(sitePath(`https://${host}/alerts/past/?a=b`)).toBe("/alerts/past");
    }
    expect(sitePath("http://localhost:3003/alerts")).toBe("/alerts");
  });

  it("keeps the root path", () => {
    expect(sitePath("/")).toBe("/");
    expect(sitePath("https://weather.gd/")).toBe("/");
  });

  it("is null for outside addresses and look-alike hosts", () => {
    expect(sitePath("https://example.com/alerts")).toBeNull();
    expect(sitePath("https://weather.gd.evil.example/alerts")).toBeNull();
    expect(sitePath("https://evil-weather.gd/alerts")).toBeNull();
    expect(sitePath("https://weather.gd@evil.example/alerts")).toBeNull();
    expect(sitePath("//evil.example/alerts")).toBeNull();
    expect(sitePath("weather.gd/alerts")).toBeNull();
    expect(sitePath("")).toBeNull();
    expect(sitePath("not a url")).toBeNull();
  });

  it("does not accept the wrong port on localhost", () => {
    expect(sitePath("http://localhost:3000/alerts")).toBeNull();
  });
});

describe("recognizeLink", () => {
  it("reads an issued product by its id, lower-cased", () => {
    expect(recognizeLink(`/weather/issued/${ID}`)).toEqual({
      type: "product",
      ref: ID,
    });
    expect(
      recognizeLink(`https://weather.gd/weather/issued/${ID.toUpperCase()}`)
    ).toEqual({ type: "product", ref: ID });
  });

  it("treats an issued path with a non-UUID as an ordinary page", () => {
    expect(recognizeLink("/weather/issued/latest")).toEqual({
      type: "page",
      ref: "/weather/issued/latest",
    });
    expect(recognizeLink(`/weather/issued/${ID}x`).type).toBe("page");
  });

  it("reads a built page from the navigation", () => {
    expect(recognizeLink("https://weather.gd/alerts/past")).toEqual({
      type: "page",
      ref: "/alerts/past",
    });
  });

  it("reads a warning identifier and decodes it", () => {
    expect(recognizeLink("/alerts/gd-2026-0042")).toEqual({
      type: "cap",
      ref: "gd-2026-0042",
    });
    expect(recognizeLink("/alerts/urn%3Aoid%3A1")).toEqual({
      type: "cap",
      ref: "urn:oid:1",
    });
  });

  it("does not read a retired menu page as a warning", () => {
    expect(recognizeLink("/alerts/advisories")).toEqual({
      type: "page",
      ref: "/alerts/advisories",
    });
    expect(recognizeLink("/alerts/marine").type).toBe("page");
  });

  it("falls back to a plain link when the identifier cannot be decoded", () => {
    expect(recognizeLink("/alerts/%E0%A4%A")).toEqual({
      type: "link",
      ref: null,
    });
  });

  it("reads an unknown site path as a page card", () => {
    expect(recognizeLink("/something/new")).toEqual({
      type: "page",
      ref: "/something/new",
    });
  });

  it("reads outside, empty and look-alike addresses as plain links", () => {
    for (const input of [
      "https://example.com/alerts/past",
      "https://weather.gd.evil.example/alerts",
      "mailto:duty@example.com",
      "javascript:alert(1)",
      "",
      "   ",
    ]) {
      expect(recognizeLink(input)).toEqual({ type: "link", ref: null });
    }
  });
});
