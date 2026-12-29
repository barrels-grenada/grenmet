import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getAirports, getNotices, getPage, getProjects } from "@/lib/content";
import { pageFrontMatter, projectFrontMatter } from "@/lib/content-schema";
import { sectionHeadings } from "@/lib/headings";

const EXPLAINED_OLD_NAME = /(?:formerly|was named) Lauriston Airport/gu;

const publicFile = (path: string) =>
  fileURLToPath(new URL(`../../public${path}`, import.meta.url));

describe("content", () => {
  it("has the pages, airports and projects the site links to", () => {
    expect(getPage("about").title).toBe("About the Authority");
    expect(getPage("leadership").groups.length).toBeGreaterThan(0);
    expect(getAirports().map((airport) => airport.icao)).toEqual([
      "TGPY",
      "TGPZ",
      "TGPG",
    ]);
    expect(getProjects().length).toBeGreaterThan(0);
  });

  // The airport website forwards its old pages here (docs/design/gaa.md).
  it("keeps the addresses that old pages will forward to", () => {
    const ids = sectionHeadings(getPage("about").content).map((h) => h.id);
    expect(ids).toEqual(
      expect.arrayContaining(["community", "environment", "partners"])
    );
    expect(getProjects().map((project) => project.slug)).toEqual(
      expect.arrayContaining([
        "30-year-master-plan",
        "herbert-a-blaize-airport-development",
        "runway-and-road-upgrade",
      ])
    );
  });

  it("points only at files that exist", () => {
    const files = [
      ...getAirports().map((airport) => airport.image),
      ...getNotices().flatMap((notice) => notice.document ?? []),
    ];
    expect(files.filter((file) => !existsSync(publicFile(file)))).toEqual([]);
  });

  it("names Carriacou's airport by its new name, the old one only as former", () => {
    const texts = [
      ...getAirports().map((a) => [a.imageAlt, a.content]),
      ...getProjects().map((p) => [p.title, p.summary, p.content]),
      ...(
        ["about", "accessibility", "careers", "leadership", "privacy"] as const
      ).map((slug) => [getPage(slug).lead, getPage(slug).content]),
    ].flat();
    expect(
      getAirports().find((airport) => airport.icao === "TGPZ")
    ).toMatchObject({
      name: "Herbert A. Blaize Airport",
      formerName: "Lauriston Airport",
    });
    expect(texts.join(" ").replaceAll(EXPLAINED_OLD_NAME, "")).not.toContain(
      "Lauriston"
    );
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
    const panel = { sign: "CRU", title: "T", text: "S", link: "L" };
    const project = {
      ...page,
      summary: "S",
      status: "planned",
      order: 1,
      panel,
    };
    expect(projectFrontMatter.safeParse(project).success).toBe(false);
    expect(
      projectFrontMatter.safeParse({ ...project, year: 2025 }).success
    ).toBe(true);
  });
});
