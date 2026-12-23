import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  getAirports,
  getNews,
  getNotices,
  getPage,
  getProjects,
} from "@/lib/content";
import { sectionHeadings } from "@/lib/headings";

const publicFile = (path: string) =>
  fileURLToPath(new URL(`../../public${path}`, import.meta.url));

describe("content", () => {
  it("has the pages, airports, projects and news the site links to", () => {
    expect(getPage("about").title).toBe("About the Authority");
    expect(getPage("leadership").groups.length).toBeGreaterThan(0);
    expect(getAirports().map((airport) => airport.icao)).toEqual([
      "TGPY",
      "TGPZ",
      "TGPG",
    ]);
    expect(getProjects().length).toBeGreaterThan(0);
    expect(getNews().length).toBeGreaterThan(0);
  });

  it("points only at files that exist", () => {
    const files = [
      ...getAirports().map((airport) => airport.image),
      ...getNotices().flatMap((notice) => notice.document ?? []),
    ];
    expect(files.filter((file) => !existsSync(publicFile(file)))).toEqual([]);
  });

  it("gives every section of the about page its own link", () => {
    const ids = sectionHeadings(getPage("about").content).map((h) => h.id);
    expect(ids.length).toBeGreaterThan(3);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
