import { describe, expect, it } from "vitest";
import { escapeXml, renderAppFeed, renderFeed } from "@/lib/feed";

describe("escapeXml", () => {
  it("escapes the five XML special characters", () => {
    expect(escapeXml(`<a href="x">Tom & Jerry's</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&apos;s&lt;/a&gt;"
    );
  });
});

describe("renderFeed", () => {
  const xml = renderFeed("https://commit.barrels.gd", [
    {
      date: "2026-10-27",
      draft: false,
      release: "1.0.0",
      slug: "v1-0-0",
      summary: "Alerts & sign-in",
      title: "First <release>",
    },
  ]);

  it("links each item to its release page", () => {
    expect(xml).toContain(
      "<link>https://commit.barrels.gd/releases/v1-0-0</link>"
    );
  });

  it("keeps the old anchor URL as the guid so readers do not show repeats", () => {
    expect(xml).toContain(
      '<guid isPermaLink="false">https://commit.barrels.gd/#v1-0-0</guid>'
    );
  });

  it("prefixes the release and escapes text", () => {
    expect(xml).toContain("<title>1.0.0: First &lt;release&gt;</title>");
    expect(xml).toContain("<description>Alerts &amp; sign-in</description>");
  });

  it("uses an RFC 822 date", () => {
    expect(xml).toContain("<pubDate>Tue, 27 Oct 2026 00:00:00 GMT</pubDate>");
  });
});

describe("renderAppFeed", () => {
  const posts = [
    {
      date: "2026-12-01",
      draft: false,
      release: "9.9.0",
      slug: "v9-9-0",
      summary: "s",
      title: "Nine <nine>",
    },
    {
      date: "2026-11-01",
      draft: false,
      release: "9.8.0",
      slug: "v9-8-0",
      summary: "s",
      title: "Eight",
    },
  ];
  const entries = [
    {
      app: "bookings" as const,
      date: "2026-12-01",
      id: "v9-9-0-1",
      prs: ["2611"],
      release: "9.9.0",
      slug: "v9-9-0",
      text: "Added sign-in links & more (#2611).",
      type: "new" as const,
    },
  ];
  const xml = renderAppFeed(
    "https://commit.barrels.gd",
    "bookings",
    posts,
    entries
  );

  it("has one item per release that changed the app", () => {
    expect(xml.match(/<item>/gu)).toHaveLength(1);
    expect(xml).toContain(
      "<link>https://commit.barrels.gd/releases/v9-9-0</link>"
    );
    expect(xml).toContain("Bookings in 9.9.0: Nine &lt;nine&gt;");
  });

  it("lists the entries escaped, and points to itself", () => {
    expect(xml).toContain("New: Added sign-in links &amp; more (#2611).");
    expect(xml).toContain(
      'href="https://commit.barrels.gd/apps/bookings/feed.xml"'
    );
  });
});

describe("renderFeed main feed", () => {
  it("is unchanged for a fixed input", () => {
    expect(
      renderFeed("https://commit.barrels.gd", [
        {
          date: "2026-12-01",
          draft: false,
          release: "9.9.0",
          slug: "v9-9-0",
          summary: "Sum & more",
          title: "Nine",
        },
        {
          date: "2026-11-01",
          draft: false,
          slug: "note",
          summary: "A note",
          title: "Note",
        },
      ])
    ).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
        "<channel>",
        "<title>Commit</title>",
        "<link>https://commit.barrels.gd</link>",
        "<description>How Barrels Grenada builds its platform, release by release.</description>",
        "<language>en</language>",
        '<atom:link href="https://commit.barrels.gd/feed.xml" rel="self" type="application/rss+xml"/>',
        '<item><title>9.9.0: Nine</title><link>https://commit.barrels.gd/releases/v9-9-0</link><guid isPermaLink="false">https://commit.barrels.gd/#v9-9-0</guid><pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate><description>Sum &amp; more</description></item>',
        '<item><title>Note</title><link>https://commit.barrels.gd/releases/note</link><guid isPermaLink="false">https://commit.barrels.gd/#note</guid><pubDate>Sun, 01 Nov 2026 00:00:00 GMT</pubDate><description>A note</description></item>',
        "</channel>",
        "</rss>",
      ].join("\n")
    );
  });
});
