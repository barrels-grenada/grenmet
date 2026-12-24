import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { CMS_API_URL: "http://cms.example.test" },
}));

import {
  fetchContentBySlug,
  fetchHomeContent,
  fetchPublishedContent,
  sectionWords,
} from "@/lib/cms";
import { sharedAnswers } from "@/lib/shared-answers";

function article(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "1",
    collection: "stories",
    title: "Season preparation",
    slug: "stories/2026/09/season-preparation",
    summary: "Get ready",
    body: "# Prepare",
    imageUrl: null,
    updatedAt: "2026-09-08T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("published content feed", () => {
  it("fetches published articles without caching", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ articles: [article()] }));
    vi.stubGlobal("fetch", fetcher);
    const result = await fetchPublishedContent();
    expect(result.status).toBe("ok");
    expect(result.articles).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledWith(
      new URL("http://cms.example.test/api/public/articles"),
      expect.objectContaining({ cache: "no-store" })
    );
  });
  it("distinguishes a service outage from an empty feed", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(Response.json({ error: "offline" }, { status: 503 }))
    );
    expect((await fetchPublishedContent()).status).toBe("unavailable");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ articles: [] }))
    );
    expect(await fetchPublishedContent()).toEqual({
      status: "ok",
      articles: [],
    });
  });
  it("rejects malformed articles", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ articles: [{ title: "x" }] }))
    );
    expect((await fetchPublishedContent()).status).toBe("unavailable");
  });
  it("rejects executable URLs in editorial links", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          articles: [
            article({
              relatedLinks: [
                {
                  title: "Unsafe",
                  category: "source",
                  url: "javascript:alert(1)",
                },
              ],
            }),
          ],
        })
      )
    );
    expect((await fetchPublishedContent()).status).toBe("unavailable");
  });
  it("fetches a single article by slug", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ articles: [article()] }));
    vi.stubGlobal("fetch", fetcher);
    const result = await fetchContentBySlug(
      "stories/2026/09/season-preparation"
    );
    expect(result.status).toBe("ok");
    expect(result.articles[0]?.collection).toBe("stories");
    expect(fetcher).toHaveBeenCalledWith(
      new URL(
        "http://cms.example.test/api/public/articles?slug=stories%2F2026%2F09%2Fseason-preparation"
      ),
      expect.objectContaining({ cache: "no-store" })
    );
  });
});

it("asks CMS for one collection", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ articles: [] }));
  vi.stubGlobal("fetch", fetcher);
  await fetchPublishedContent("stories");
  expect(fetcher).toHaveBeenCalledWith(
    new URL("http://cms.example.test/api/public/articles?collection=stories"),
    expect.anything()
  );
});

describe("home feed", () => {
  it("keeps each section's own state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          deskUpdates: {
            status: "ok",
            items: [article({ collection: "desk-updates" })],
          },
          stories: { status: "unavailable" },
          questions: { status: "ok", items: [] },
          weatherNow: {
            status: "ok",
            items: {
              note: {
                text: "Showers ease by mid-afternoon.",
                postedAt: "2026-09-29T14:00:00Z",
                expiresAt: "2026-09-29T16:00:00Z",
                alertUrl: null,
              },
            },
          },
          discover: { status: "unavailable" },
          settings: { discoverCards: ["sky"], hiddenSections: ["stories"] },
        })
      )
    );
    const home = await fetchHomeContent();
    expect(home.deskUpdates.articles).toHaveLength(1);
    expect(home.stories.status).toBe("unavailable");
    expect(home.weatherNow?.note?.text).toBe("Showers ease by mid-afternoon.");
    expect(home.settings.hiddenSections).toEqual(["stories"]);
    // A CMS without section wording or read-more links still parses.
    expect(home.settings.sectionCopy).toEqual({});
    expect(home.settings.exploreReading).toEqual({});
  });
  it("keeps the good card pictures and drops an incomplete one", async () => {
    const picture = {
      src: "https://cms.barrels.gd/api/media/file/a.png",
      alt: "An invented cloud",
      credit: "Photo: GMS",
    };
    const unavailable = { status: "unavailable" };
    const respond = (cardPictures: unknown) =>
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          Response.json({
            deskUpdates: unavailable,
            stories: unavailable,
            questions: unavailable,
            weatherNow: unavailable,
            discover: unavailable,
            settings: { discoverCards: [], hiddenSections: ["stories"] },
            cardPictures,
          })
        )
      );
    respond({
      briefing: picture,
      marine: { ...picture, credit: " " },
      outlook: { ...picture, src: "https://example.com/api/media/file/a.png" },
      climate: { ...picture, src: "http://cms.example.test/other/a.png" },
    });
    expect((await fetchHomeContent()).cardPictures).toEqual({
      briefing: picture,
    });
    sharedAnswers.clear();
    respond("nonsense");
    const home = await fetchHomeContent();
    expect(home.cardPictures).toEqual({});
    expect(home.settings.hiddenSections).toEqual(["stories"]);
  });
  it("reports every section unavailable when the CMS is down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({}, { status: 503 }))
    );
    const home = await fetchHomeContent();
    expect(
      [home.deskUpdates, home.stories, home.questions].map(
        (part) => part.status
      )
    ).toEqual(["unavailable", "unavailable", "unavailable"]);
    expect(home.weatherNow).toBeNull();
    expect(home.settings.hiddenSections).toEqual([]);
  });
});

describe("routes", () => {
  it("serves each collection under its own section", async () => {
    const { contentHref, contentSlug, questionHref } = await import(
      "@/lib/cms"
    );
    expect(
      contentHref({ collection: "desk-updates", slug: "updates/2026/09/x" })
    ).toBe("/explore/updates/2026/09/x");
    expect(
      contentHref({ collection: "stories", slug: "stories/2026/09/x" })
    ).toBe("/explore/news/2026/09/x");
    expect(contentSlug("stories", ["2026", "09", "x"])).toBe(
      "stories/2026/09/x"
    );
    expect(questionHref("questions/what-is-a-tropical-wave")).toBe(
      "/explore/explained/what-is-a-tropical-wave"
    );
  });

  it("words a section with editor text over the code's defaults", () => {
    const settings = {
      sectionCopy: { stories: { title: "Island stories", intro: "" } },
    };
    const defaults = { kicker: "Earth & Weather", title: "Stories" };
    expect(sectionWords(settings, "stories", defaults)).toEqual({
      kicker: "Earth & Weather",
      title: "Island stories",
      intro: undefined,
    });
    expect(sectionWords(settings, "desk", defaults)).toEqual({
      ...defaults,
      intro: undefined,
    });
    expect(sectionWords({ sectionCopy: {} }, "stories", defaults).title).toBe(
      "Stories"
    );
  });
});
