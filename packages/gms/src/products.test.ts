import { describe, expect, it } from "vitest";
import bulletinCases from "./bulletin-number-cases.json";
import type { ProductKind } from "./products";
import {
  BULLETIN_CATEGORIES,
  capInsertTargets,
  fillableFields,
  isBulletin,
  isForecastKind,
  isMarineKind,
  isProductKind,
  PRODUCT_KINDS,
  parameterKey,
  productFields,
  productTitle,
  proposeBulletinNumber,
} from "./products";

const KINDS = Object.keys(PRODUCT_KINDS) as ProductKind[];

interface BulletinCase {
  expected: number;
  issuedAt: string;
  kind: string;
  name: string;
  published: {
    bulletinNumber: string;
    id?: string;
    issuedAt: string;
    notice: string;
    updatedAt?: string;
    validTo: string;
  }[];
  validTo?: string;
}

describe("bulletin numbers", () => {
  it.each<BulletinCase>(bulletinCases)("$name", (bulletinCase) => {
    const { kind, issuedAt, published, expected } = bulletinCase;
    if (!isProductKind(kind)) throw new Error("Unknown bulletin kind");
    const products = published.map(({ id, updatedAt, ...values }, index) => ({
      id: id ?? String(index),
      kind,
      publishedRevision: 1,
      updatedAt,
      values,
    }));
    const validTo = bulletinCase.validTo ?? "2026-11-10T15:00";
    expect(
      proposeBulletinNumber(kind, issuedAt, products, undefined, validTo)
    ).toBe(String(expected));
  });
});

describe("product kinds", () => {
  it("accepts listed kinds and rejects everything else", () => {
    for (const kind of KINDS) expect(isProductKind(kind)).toBe(true);
    for (const bad of ["", "Morning", "unknown", "constructor", "toString"]) {
      expect(isProductKind(bad)).toBe(false);
    }
  });

  it("splits kinds into forecasts and bulletins with no overlap", () => {
    for (const kind of KINDS) {
      expect(isForecastKind(kind) && isBulletin(kind)).toBe(false);
    }
    expect(KINDS.filter(isForecastKind).sort()).toEqual([
      "evening",
      "marine-forecast",
      "midday",
      "morning",
    ]);
    expect(KINDS.filter(isBulletin).sort()).toEqual(
      Object.keys(BULLETIN_CATEGORIES).sort()
    );
  });

  it("flags the two marine kinds", () => {
    expect(KINDS.filter(isMarineKind).sort()).toEqual([
      "marine",
      "marine-forecast",
    ]);
  });

  it("titles bulletins with the word Bulletin and others as named", () => {
    expect(productTitle("cyclone")).toBe("Tropical Cyclone Bulletin");
    expect(productTitle("morning")).toBe("Morning Forecast");
    expect(productTitle("marine-forecast")).toBe("Marine Forecast");
  });
});

describe("productFields", () => {
  it.each(KINDS)("%s has unique keys and labelled fields", (kind) => {
    const fields = productFields(kind);
    expect(fields.length).toBeGreaterThan(0);
    const keys = fields.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const f of fields) {
      expect(f.key.trim()).not.toBe("");
      expect(f.label.trim()).not.toBe("");
      expect(f.section.trim()).not.toBe("");
    }
  });

  it("every select option list is non-empty and free of repeats", () => {
    for (const kind of KINDS) {
      for (const f of productFields(kind)) {
        if (!f.options) continue;
        expect(f.options.length).toBeGreaterThan(0);
        expect(new Set(f.options).size).toBe(f.options.length);
      }
    }
  });
});

describe("fillableFields", () => {
  it("returns only fields marked for that source", () => {
    const fields = fillableFields("morning", "almanac");
    expect(fields.map((f) => f.key)).toEqual(
      expect.arrayContaining(["sunsetToday", "sunriseTomorrow"])
    );
    for (const f of fields) expect(f.fillFrom).toBe("almanac");
  });
});

describe("capInsertTargets", () => {
  it("offers Day 1 to 4 weather on the evening forecast only", () => {
    const evening = capInsertTargets("evening").map((t) => t.value);
    expect(evening).toEqual([
      "summary",
      "day1Weather",
      "day2Weather",
      "day3Weather",
      "day4Weather",
    ]);
    expect(capInsertTargets("morning").map((t) => t.value)).toEqual([
      "summary",
    ]);
  });

  it("offers fields that exist on the product", () => {
    for (const kind of KINDS) {
      const keys = productFields(kind).map((f) => f.key);
      for (const target of capInsertTargets(kind)) {
        expect(keys).toContain(target.value);
      }
    }
  });

  it("is empty for a kind with no insertion point", () => {
    expect(capInsertTargets("climate-bulletin")).toEqual([]);
  });
});

describe("parameterKey", () => {
  it("returns the bare name without a prefix", () => {
    expect(parameterKey("", "windDirFrom")).toBe("windDirFrom");
  });

  it("prefixes and capitalises", () => {
    expect(parameterKey("day1", "windDirFrom")).toBe("day1WindDirFrom");
  });
});
