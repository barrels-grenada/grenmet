// @vitest-environment node
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { writeCmsContent } from "../../scripts/cms-content.mjs";
import { leadStories } from "./discovery";

const BASE = "https://cms.example.test";
const SITE_COPY = /^\/cms\//u;
const story = (over: object = {}) => ({
  slug: "sport/swim-weekend",
  title: "Swim weekend",
  dek: "A standfirst.",
  byline: "A. Writer",
  // 02:00 UTC is still the evening before in Grenada.
  publishedAt: "2027-01-02T02:00:00.000Z",
  updatedAt: "2027-01-02T02:00:00.000Z",
  bodyMarkdown: "The story.",
  tags: ["swim"],
  sources: [
    { label: "Release", url: "https://example.test/a" },
    { label: "Trap", url: "javascript:alert(1)" },
  ],
  picture: {
    url: "/api/media/file/swim.webp",
    alt: "Swimmers",
    credit: null,
  },
  ...over,
});
const brief = {
  slug: "2027-01-02",
  date: "2027-01-02",
  title: "Today",
  dek: "A standfirst.",
  presenter: "A. Presenter",
  bodyMarkdown: "Good morning.",
};

const cms =
  (stories: object[], briefs: object[] = [brief], status = 200) =>
  (url: URL) => {
    if (url.pathname.startsWith("/api/media/"))
      return Promise.resolve(new Response("picture"));
    const items = url.searchParams.get("kind") === "stories" ? stories : briefs;
    return Promise.resolve(
      Response.json({ items, nextPage: null }, { status })
    );
  };

let root = "";
const write = (fetchImpl: (url: URL) => Promise<Response>, base = BASE) =>
  writeCmsContent({
    root,
    sections: ["sport"],
    base,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "signal-cms-"));
});

describe("Signal content from the CMS", () => {
  it("leaves the site to its files when no CMS is named", async () => {
    const content = await write(cms([]), "");
    expect(content).toEqual({ source: "files", stories: [], briefs: [] });
    await expect(
      readFile(path.join(root, "src/generated/cms.json"), "utf8")
    ).resolves.toContain('"files"');
  });

  it("takes stories, briefs and a copy of each picture", async () => {
    const content = await write(cms([story()]));
    expect(content.stories[0]).toMatchObject({
      section: "sport",
      slug: "swim-weekend",
      author: "A. Writer",
      publishedAt: "2027-01-01",
      markdown: "The story.",
      sources: [{ label: "Release", url: "https://example.test/a" }],
      picture: { alt: "Swimmers", src: expect.stringMatching(SITE_COPY) },
    });
    expect(content.briefs[0]).toMatchObject({ date: "2027-01-02" });
    await expect(readdir(path.join(root, "public/cms"))).resolves.toHaveLength(
      1
    );
  });

  it("keeps the feed's order within a day, and the first of an address", async () => {
    const content = await write(
      cms([
        story({ slug: "sport/newest" }),
        story({ slug: "sport/middle" }),
        story({ slug: "sport/oldest" }),
        story({ slug: "sport/newest", title: "Older copy" }),
      ])
    );
    const stories = content.stories as { slug: string; title: string }[];
    expect(stories.map((item) => [item.slug, item.title])).toEqual([
      ["newest", "Swim weekend"],
      ["middle", "Swim weekend"],
      ["oldest", "Swim weekend"],
    ]);
  });

  it("keeps a picture's caption, source and licence, and only web links", async () => {
    const picture = {
      url: "/api/media/file/swim.webp",
      alt: "Swimmers",
      credit: "A. Photographer",
      caption: "File photo. Not the event.",
      sourceUrl: "https://name:word@example.test/a",
      licence: { label: "CC BY 4.0", url: "https://example.test/licence" },
    };
    const content = await write(cms([story({ picture })]));
    expect(content.stories).toMatchObject([
      {
        picture: {
          caption: "File photo. Not the event.",
          license: { label: "CC BY 4.0" },
        },
      },
    ]);
    const [first] = content.stories as { picture: { source?: string } }[];
    expect(first?.picture.source).toBeUndefined();
  });

  it("says a story has no picture, so that no file photo stands in", async () => {
    const content = await write(cms([story({ picture: null })]));
    expect(content.stories).toMatchObject([{ picture: null }]);
  });

  it("lets the last story, or the last brief, be taken down", async () => {
    await expect(write(cms([]))).resolves.toMatchObject({ stories: [] });
    await expect(write(cms([story()], []))).resolves.toMatchObject({
      briefs: [],
    });
  });

  it("reads every page, and refuses a list with no clear next one", async () => {
    const paged = (next: (page: number) => unknown) => (url: URL) => {
      if (url.pathname.startsWith("/api/media/"))
        return Promise.resolve(new Response("picture"));
      const page = Number(url.searchParams.get("page"));
      return Promise.resolve(
        url.searchParams.get("kind") === "stories"
          ? Response.json({
              items: [story({ slug: `sport/page-${page}` })],
              nextPage: next(page),
            })
          : Response.json({ items: [brief], nextPage: null })
      );
    };
    await expect(
      write(paged((page) => (page < 3 ? page + 1 : null)))
    ).resolves.toMatchObject({
      stories: [{ slug: "page-1" }, { slug: "page-2" }, { slug: "page-3" }],
    });
    for (const next of [() => 1, () => undefined, () => 5])
      await expect(write(paged(next))).rejects.toThrow("which page is next");
  });

  it("fails the build rather than publish less than everything", async () => {
    await expect(write(cms([], []))).rejects.toThrow("both feeds are empty");
    await expect(
      write(cms([story()]), "http://cms.example.test")
    ).rejects.toThrow("not an https address");
    await expect(
      write(cms([story()]), "https://name:word@cms.example.test")
    ).rejects.toThrow("must not hold a sign-in");
    for (const mistyped of [
      "name:word@cms.example.test",
      "https://name:word@cms example test",
    ]) {
      const refused = await write(cms([story()]), mistyped).then(
        (): Error & { input?: string } => new Error("the site was built"),
        (error: Error & { input?: string }) => error
      );
      expect(refused.message).toContain("the CMS address");
      expect(`${refused.message}${refused.input ?? ""}`).not.toContain("word");
    }
    await expect(write(cms([story({ bodyMarkdown: " " })]))).rejects.toThrow(
      "bodyMarkdown"
    );
    await expect(write(cms([story()], [brief], 503))).rejects.toThrow("503");
    await expect(write(cms([story({ title: "" })]))).rejects.toThrow("title");
    await expect(write(cms([story({ slug: "made-up/x" })]))).rejects.toThrow(
      "section"
    );
    for (const url of [
      "https://elsewhere.example.test/a.webp",
      "/api/media/file/a.svg",
    ])
      await expect(
        write(cms([story({ picture: { url, alt: "x" } })]))
      ).rejects.toThrow("not a picture");
    for (const [url, why] of [
      ["http://[", "address is unreadable"],
      ["https://name:word@cms.example.test/api/media/file/a.webp", "sign-in"],
    ]) {
      const refused = await write(
        cms([story({ picture: { url, alt: "x" } })])
      ).then(
        () => new Error("the site was built"),
        (error: Error) => error
      );
      expect(refused.message).toContain(why);
      expect(refused.message).not.toContain(url);
    }
  });
});

it("fills the front page's leads with the newest stories", () => {
  const items = ["a", "b", "c", "d", "e", "f"].map((slug) => ({
    section: "sport",
    slug,
    draft: false,
    publishedAt: "2027-01-01",
  }));
  expect(leadStories(items).map((item) => item.slug)).toEqual([
    "a",
    "b",
    "c",
    "d",
    "e",
  ]);
});
