import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { AIRLINES } from "@/lib/airlines";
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
  expect(firstPage).toContain(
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

it("links to pages that exist", () => {
  const links = [
    ...MAIN_LINKS,
    ...FOOTER_LINKS,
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
