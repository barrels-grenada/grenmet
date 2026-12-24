import type { Payload } from "payload";
import { describe, expect, it, vi } from "vitest";
import { DeskUpdates } from "../collections/desk-updates";
import type { EditorialLink } from "./editorial-links";
import {
  findArticles,
  findHomepage,
  optionLabel,
  toArticle,
  toBasedOn,
  toLivePost,
} from "./public-feed";
import { feedRead } from "./reader-fields";

describe("optionLabel", () => {
  it("reads labels from the schema", () => {
    expect(optionLabel(DeskUpdates, "kind", "service-notice")).toBe(
      "Service notice"
    );
    expect(optionLabel(DeskUpdates, "kind", "tropical-outlook")).toBe(
      "Tropical weather outlook"
    );
    // The old values are gone from the list; the migration moved them.
    expect(optionLabel(DeskUpdates, "kind", "public-notice")).toBeNull();
    expect(optionLabel(DeskUpdates, "kind", "unknown")).toBeNull();
    expect(optionLabel(DeskUpdates, "kind", undefined)).toBeNull();
  });
});

describe("the author of an article", () => {
  const author = (authorName: unknown) =>
    toArticle("desk-updates", {
      id: 1,
      title: "Post",
      slug: "updates/2026/12/post",
      authorName,
      updatedAt: "2026-12-22T00:00:00.000Z",
    }).authorName;
  it("is a person's name, or null for the site to show the office", () => {
    expect(author("Asha Example")).toBe("Asha Example");
    expect(author("asha.example")).toBeNull();
    expect(author(undefined)).toBeNull();
  });

  it("is read with the posts, in one query for each list", async () => {
    const find = vi.fn().mockResolvedValue({ docs: [] });
    const payload = { find, findGlobal: async () => ({}) };
    const named = feedRead();
    await findArticles(payload as unknown as Payload, "stories");
    expect(find.mock.calls).toEqual([[expect.objectContaining(named)]]);
    find.mockClear();
    await findHomepage(payload as unknown as Payload);
    expect(find.mock.calls).toEqual([
      [expect.objectContaining({ collection: "stories", ...named })],
      [expect.objectContaining({ collection: "questions", ...named })],
    ]);
  });
});

describe("live post media", () => {
  const post = (kind: string) =>
    toLivePost({
      id: 1,
      kind,
      title: "Post",
      mediaUrl: "https://youtu.be/abc123",
      updatedAt: "2026-10-28T00:00:00.000Z",
    } as never);
  it("carries a media link only for video and audio", () => {
    expect(post("video").mediaUrl).toBe("https://youtu.be/abc123");
    expect(post("audio").mediaUrl).toBe("https://youtu.be/abc123");
    for (const kind of ["update", "satellite", "radar", "wind", "seas"])
      expect(post(kind).mediaUrl).toBeNull();
  });
});

describe("desk post sharing and placement (owner, 1 Nov 2026)", () => {
  const link = (overrides: Partial<EditorialLink>): EditorialLink => ({
    url: "https://weather.barrels.gd/weather/issued/x",
    type: "product",
    ref: "00000000-0000-4000-8000-000000000001",
    title: "Evening Forecast · issued 2026-10-27 18:00",
    category: "forecast",
    isMain: false,
    ...overrides,
  });

  it("is based on the main product link, else the first product link", () => {
    const main = link({
      isMain: true,
      ref: "11111111-1111-4111-8111-111111111111",
    });
    expect(toBasedOn([link({}), main])?.productId).toBe(
      "11111111-1111-4111-8111-111111111111"
    );
    expect(toBasedOn([link({})])?.productId).toBe(
      "00000000-0000-4000-8000-000000000001"
    );
  });

  it("is not based on an outside link or on nothing", () => {
    expect(
      toBasedOn([
        {
          url: "https://example.com/story",
          type: "link",
          ref: null,
          title: "A story",
          category: "source",
          isMain: false,
        },
      ])
    ).toBeNull();
    expect(toBasedOn([])).toBeNull();
  });

  it("shares the general social image first, then the cover", () => {
    const base = {
      id: 1,
      slug: "updates/2026/11/a",
      title: "A",
      summary: "s",
      body: null,
      updatedAt: "2026-11-01T12:00:00Z",
      relatedLinks: [],
      kind: "announcement",
      format: "standard",
    };
    const cover = { url: "/api/media/file/cover.jpg", alt: "c" };
    const social = { url: "/api/media/file/social.jpg", alt: "s" };
    expect(
      toArticle("desk-updates", {
        ...base,
        image: cover,
        social: { image: social },
      }).socialImageUrl
    ).toBe("/api/media/file/social.jpg");
    expect(
      toArticle("desk-updates", { ...base, image: cover, social: {} })
        .socialImageUrl
    ).toBe("/api/media/file/cover.jpg");
  });

  it("keeps the plain text and adds the formatted text beside it", () => {
    const body = {
      root: {
        children: [
          {
            children: [{ format: 1, text: "Rain", type: "text" }],
            type: "paragraph",
          },
        ],
      },
    };
    const article = toArticle("desk-updates", {
      id: 1,
      slug: "updates/2026/11/a",
      title: "A",
      summary: "s",
      body,
      updatedAt: "2026-11-01T12:00:00Z",
      relatedLinks: [],
      kind: "announcement",
      format: "standard",
    });
    expect(article.body).toBe("Rain");
    expect(article.bodyMarkdown).toBe("**Rain**");
  });

  const post = {
    id: 1,
    slug: "updates/2026/11/a",
    title: "A",
    updatedAt: "2026-11-01T12:00:00Z",
    pinned: true,
  };
  const now = new Date("2026-11-01T16:00:00Z");

  it("a pin past its until time is not sent as pinned", () => {
    const ended = { ...post, pinUntil: "2026-11-01T11:59:00-04:00" };
    const article = toArticle("desk-updates", ended, now);
    expect(article.pinned).toBe(false);
    expect(article).not.toHaveProperty("pinUntil");
  });

  it("a pin with no until time stays pinned", () => {
    expect(toArticle("desk-updates", post, now).pinned).toBe(true);
    expect(
      toArticle("desk-updates", { ...post, pinUntil: null }, now).pinned
    ).toBe(true);
  });

  it("ends the pin at the chosen instant and never pins an unticked post", async () => {
    const timed = { ...post, pinUntil: "2026-11-01T12:00:00-04:00" };
    expect(toArticle("desk-updates", timed, now).pinned).toBe(false);
    const find = vi.fn().mockResolvedValue({
      docs: [timed, { ...timed, id: 2, pinned: false }],
    });
    const articles = await findArticles({ find } as never, "desk-updates", {
      now: new Date(now.getTime() - 1),
    });
    expect(articles.map((article) => article.pinned)).toEqual([true, false]);
  });
});
