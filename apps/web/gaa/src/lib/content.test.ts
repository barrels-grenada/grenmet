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
import { pageFrontMatter, projectFrontMatter } from "@/lib/content-schema";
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

describe("front matter", () => {
  const page = { content: "", title: "A", lead: "B" };
  const people = [{ name: "Example", role: "Chair" }];
  const groups = [{ name: "Board", intro: "Text", people }];

  it("takes names only with the day they were confirmed", () => {
    expect(pageFrontMatter.safeParse({ ...page, groups }).success).toBe(false);
    expect(
      pageFrontMatter.safeParse({ ...page, asOf: "2030-01-01", groups }).success
    ).toBe(true);
  });

  it("takes a planned project only with its year", () => {
    const project = { ...page, summary: "S", status: "planned", order: 1 };
    expect(projectFrontMatter.safeParse(project).success).toBe(false);
    expect(
      projectFrontMatter.safeParse({ ...project, year: 2025 }).success
    ).toBe(true);
  });
});
