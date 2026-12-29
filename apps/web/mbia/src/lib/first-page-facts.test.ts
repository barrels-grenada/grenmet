import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { AIRLINES } from "@/lib/airlines";
import {
  DIRECTORY,
  datesFrom,
  GOOD_TO_KNOW,
  GRENADA_DATES,
  PLACES_TO_SEE,
  PREMIUM_SERVICES,
} from "@/lib/first-page";
import { JOURNEYS } from "@/lib/journeys";
import { FOOTER_LINKS, MAIN_LINKS } from "@/lib/nav";

// The first page repeats facts of the content pages. These fail when the page
// it was taken from changes, so both change together.
const app = path.join(import.meta.dirname, "../..");
const read = (file: string) =>
  readFileSync(path.join(app, "content", `${file}.mdx`), "utf8");

it("names the airlines and addresses of the airlines page", () => {
  const page = read("travel/airlines-serving");
  for (const airline of AIRLINES) {
    expect(page).toContain(airline.href);
  }
});

it("repeats the parking rates and size of the parking page", () => {
  const page = read("travel/parking-at-mbia");
  expect(page).toContain("$3.50 per hour or part thereof");
  expect(page).toContain(
    "$28.00 per calendar day (up to a maximum of eight hours per day)"
  );
  expect(page).toContain("approximately 200 vehicles");

  const firstPage = readFileSync(path.join(app, "src/app/page.tsx"), "utf8");
  expect(firstPage.replaceAll(/\s+/gu, " ")).toContain(
    "per calendar day, up to a maximum of eight hours per day"
  );
});

it("repeats how long a passport must be valid", () => {
  expect(read("travel/visa-immigration-guidelines")).toContain(
    "at least six (6) months beyond your arrival date"
  );
});

it("repeats when check-in closes", () => {
  expect(read("travel/travel-tips-faqs")).toContain(
    "closes one hour before departure"
  );
});

it("repeats the airport's services and prices", () => {
  const lounge = read("at-the-airport/executive-lounge");
  expect(lounge).toContain("US$30.00 / XCD$80.00** for a three (3) hour stay");
  const wifi = read("at-the-airport/services-amenities");
  expect(wifi).toContain("select “Digicel Wi-Fi”");
  const tips = read("travel/travel-tips-faqs");
  expect(tips).toContain("MBIA does not offer luggage storage");
  expect(tips).toContain("mailbox located in the arrival concourse");
  expect(read("travel/health-safety-protocols")).toContain(
    "located in the Arrivals Hall"
  );
  const dine = read("at-the-airport/dine");
  for (const name of [
    "Rituals Coffee House",
    "Skyline Café",
    "Ants Nest",
    "Spice Isle Coffee",
    "First Class Restaurant",
  ]) {
    expect(dine).toContain(name);
  }
});

it("links to pages that exist", () => {
  const links = [
    ...MAIN_LINKS,
    ...FOOTER_LINKS,
    ...DIRECTORY.flatMap(({ entries }) => entries),
    ...GOOD_TO_KNOW,
    ...PREMIUM_SERVICES,
    ...Object.values(JOURNEYS).flatMap(({ steps }) =>
      steps.flatMap(({ link }) => (link ? [link] : []))
    ),
  ];
  for (const { href } of links) {
    const [, section, slug] = href.split("/");
    if (slug && existsSync(path.join(app, "content", section ?? ""))) {
      expect(existsSync(path.join(app, `content${href}.mdx`)), href).toBe(true);
    }
  }
});

it("leaves out a date in Grenada once it is over there", () => {
  const titles = (now: string) =>
    datesFrom(new Date(now)).map(({ title }) => title);
  expect(titles("2027-02-07T23:59:00-04:00")).toContain("Independence Day");
  expect(titles("2027-02-08T00:00:00-04:00")).not.toContain("Independence Day");
  expect(datesFrom(new Date("2028-01-01T00:00:00-04:00"))).toEqual([]);
  expect(GRENADA_DATES).toHaveLength(3);
});

it("has a picture for each place to see", () => {
  for (const { image } of PLACES_TO_SEE) {
    expect(existsSync(path.join(app, "public", image)), image).toBe(true);
  }
});
