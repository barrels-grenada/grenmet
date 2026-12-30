import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { BUSINESS, FEES_AND_RULES, HISTORY } from "@/lib/home";
import { AIRPORT_SITE_URL } from "@/lib/site";

// The first page repeats facts of the airport website. These fail when the page
// a fact was taken from changes, so both change together.
const app = path.join(import.meta.dirname, "../..");
const airportSite = path.join(app, "../mbia/content");
const read = (file: string) =>
  readFileSync(path.join(airportSite, `${file}.mdx`), "utf8");

it("links to pages that the airport website has", () => {
  for (const { href } of [...BUSINESS, ...FEES_AND_RULES]) {
    const page = href.replace(AIRPORT_SITE_URL, "");
    expect(existsSync(path.join(airportSite, `${page}.mdx`)), href).toBe(true);
  }
});

it("repeats the prices and rules of the airport website", () => {
  expect(read("business/meeting-events-spaces")).toContain("XCD $345.00");
  const filming = read("corporate/filming-photography");
  expect(filming).toContain("XCD $950.00 per day");
  expect(filming).toContain("at least 10 days prior");
  expect(read("corporate/drone-policy")).toContain("within 5 km");
  expect(read("business/aeronautical-fee")).toContain("Updated-Dec-2023");
});

it("has every photo that it names", () => {
  const photos = [
    ...BUSINESS.flatMap(({ photo }) => (photo ? [photo.src] : [])),
    ...HISTORY.map(({ image }) => image),
  ];
  for (const photo of photos) {
    expect(existsSync(path.join(app, "public", photo)), photo).toBe(true);
  }
});
