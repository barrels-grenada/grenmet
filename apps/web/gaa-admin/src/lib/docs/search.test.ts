import { describe, expect, it } from "vitest";
import type { DocsSearchPage } from "./search";
import { searchDocs } from "./search";
import { docsSections } from "./sections";

const SOURCE = `# Title

Intro with a [guide](/quickstart). {{ className: 'lead' }}

## Watch phase

- **Secure** the radar.

<Button href="/x">
  <>Read</>
</Button>

## Watch phase

| Name | Vehicle |
| --- | --- |
`;

describe("docsSections", () => {
  it("cuts a page into h2 sections of plain text", () => {
    expect(docsSections(SOURCE)).toEqual([
      { heading: "", id: "", text: "Intro with a guide." },
      {
        heading: "Watch phase",
        id: "watch-phase",
        text: "Secure the radar. Read",
      },
      { heading: "Watch phase", id: "watch-phase-2", text: "Name Vehicle" },
    ]);
  });

  it("reads no heading or markup inside a code block", () => {
    const code =
      "## Real\n\n```bash\n## not a heading\ncurl <url>\n```\n## Next ##";
    expect(docsSections(code)).toEqual([
      { heading: "Real", id: "real", text: "## not a heading curl <url>" },
      { heading: "Next", id: "next", text: "" },
    ]);
  });
});

const pages: DocsSearchPage[] = [
  {
    href: "/docs/plan",
    title: "Cyclone plan",
    sections: [
      { heading: "", id: "", text: "Preparations for both airports." },
      { heading: "Radar", id: "radar", text: "Secure the radar dome." },
    ],
  },
  {
    href: "/docs/radar",
    title: "Radar",
    sections: [{ heading: "", id: "", text: "Daily checks." }],
  },
];

describe("searchDocs", () => {
  it("ranks a title match above a heading match and links the section", () => {
    expect(searchDocs(pages, "RADAR").map((r) => r.href)).toEqual([
      "/docs/radar",
      "/docs/plan#radar",
    ]);
  });

  it("needs every word, wherever it is on the page", () => {
    expect(searchDocs(pages, "airports dome").map((r) => r.title)).toEqual([
      "Cyclone plan",
    ]);
    expect(searchDocs(pages, "airports unicorn")).toEqual([]);
  });

  it("answers an empty query with nothing", () => {
    expect(searchDocs(pages, "   ")).toEqual([]);
  });
});
