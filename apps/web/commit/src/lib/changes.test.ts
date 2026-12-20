import { describe, expect, it } from "vitest";
import { allPosts } from "../../.content-collections/generated";
import type { ChangeEntry } from "./changes";
import {
  appsWithEntries,
  buildChangeIndex,
  clearFilters,
  extractEntries,
  filterEntries,
  hasFilters,
  NO_FILTERS,
  parseFilters,
  serializeFilters,
} from "./changes";

const post = {
  slug: "v9-9-0",
  date: "2026-12-01",
  release: "9.9.0",
  content: `
Intro text.

<New>
<Entry app="bookings" status="live">Added **sign-in links** (#2611).</Entry>
<Entry>Added a [thing](https://example.com) with no app (#2702, #2703).</Entry>
</New>

<Fixed>
<Entry app="account">Fixed the username check (#2691).</Entry>
</Fixed>

<Breaking>
<Notice app="api" action="Re-run your client (#4000).">Changed a field (#3999).</Notice>
</Breaking>
`,
};

describe("extractEntries", () => {
  const entries = extractEntries(post);

  it("reads every entry with its type, app, status and post", () => {
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({
      id: "v9-9-0-1",
      type: "new",
      app: "bookings",
      status: "live",
      slug: "v9-9-0",
      release: "9.9.0",
      date: "2026-12-01",
    });
    expect(entries[2]).toMatchObject({ type: "fixed", app: "account" });
    expect(entries[3]).toMatchObject({ type: "breaking", app: "api" });
  });

  it("strips Markdown and collects pull request numbers", () => {
    expect(entries[0]?.text).toBe("Added sign-in links (#2611).");
    expect(entries[1]?.text).toBe("Added a thing with no app (#2702, #2703).");
    expect(entries[1]?.app).toBeUndefined();
    expect(entries[1]?.prs).toEqual(["2702", "2703"]);
  });

  it("appends a notice's action to its text", () => {
    expect(entries[3]?.text).toContain(
      "What you need to do: Re-run your client"
    );
  });

  it("keeps literal characters and the text of code spans", () => {
    const [entry] = extractEntries({
      ...post,
      content:
        "<Fixed><Entry>Fixed `user_name` and snake_case keys, *really* __now__ (#1234).</Entry></Fixed>",
    });
    expect(entry?.text).toBe(
      "Fixed user_name and snake_case keys, really now (#1234)."
    );
  });

  it("leaves out comments and fenced code the release page hides", () => {
    const entries = extractEntries({
      ...post,
      content: [
        "<New>",
        "<Entry>Shown (#1111).{/* follow up privately */}</Entry>",
        "<!-- <Entry>Hidden HTML comment (#2222).</Entry> -->",
        "{/* <Entry>Hidden MDX comment (#3333).</Entry> */}",
        "```mdx",
        "<Entry>An example in a code block (#4444).</Entry>",
        "```",
        "  ```",
        "  <Entry>An indented code block (#5555).</Entry>",
        "  ```",
        "```",
        "<Entry>Closed by a longer fence (#6666).</Entry>",
        "````",
        "</New>",
      ].join("\n"),
    });
    expect(entries.map((entry) => entry.text)).toEqual(["Shown (#1111)."]);
  });

  it("ignores unknown apps and posts with no entries", () => {
    const [entry] = extractEntries({
      ...post,
      content: '<New><Entry app="nope">Added x (#1234).</Entry></New>',
    });
    expect(entry?.app).toBeUndefined();
    expect(extractEntries({ ...post, content: "### Prose only" })).toEqual([]);
  });
});

describe("filterEntries", () => {
  const entries = extractEntries(post);
  const ids = (list: ChangeEntry[]) => list.map((entry) => entry.id);

  it("returns everything with no filters", () => {
    expect(filterEntries(entries, NO_FILTERS)).toHaveLength(4);
  });

  it("filters by app, with general for entries that name none", () => {
    expect(
      ids(filterEntries(entries, { ...NO_FILTERS, app: "bookings" }))
    ).toEqual(["v9-9-0-1"]);
    expect(
      ids(filterEntries(entries, { ...NO_FILTERS, app: "general" }))
    ).toEqual(["v9-9-0-2"]);
  });

  it("filters by type", () => {
    expect(
      ids(filterEntries(entries, { ...NO_FILTERS, type: "fixed" }))
    ).toEqual(["v9-9-0-3"]);
  });

  it("searches case-insensitively and needs every word", () => {
    expect(
      ids(filterEntries(entries, { ...NO_FILTERS, q: "USERNAME check" }))
    ).toEqual(["v9-9-0-3"]);
    expect(
      filterEntries(entries, { ...NO_FILTERS, q: "username zebra" })
    ).toEqual([]);
  });

  it("combines filters", () => {
    expect(
      filterEntries(entries, { app: "account", type: "new", q: "" })
    ).toEqual([]);
  });
});

describe("filters in the URL", () => {
  it("round-trips", () => {
    const filters = { app: "bookings", type: "new", q: "sign in" } as const;
    expect(serializeFilters(filters)).toBe("?app=bookings&type=new&q=sign+in");
    expect(parseFilters(serializeFilters(filters))).toEqual(filters);
  });

  it("is empty with no filters, and ignores unknown values", () => {
    expect(serializeFilters(NO_FILTERS)).toBe("");
    expect(parseFilters("?app=nope&type=huge")).toEqual(NO_FILTERS);
    expect(hasFilters(parseFilters("?q=%20"))).toBe(false);
    expect(hasFilters(parseFilters("?type=fixed"))).toBe(true);
  });
});

describe("the real posts", () => {
  const entries = buildChangeIndex(
    allPosts
      .filter((p) => !p.draft)
      .toSorted((a, b) => b.date.localeCompare(a.date))
  );

  it("has structured entries with known apps", () => {
    expect(entries.length).toBeGreaterThan(0);
    expect(appsWithEntries(entries).length).toBeGreaterThan(0);
  });

  it("gives every entry a unique id", () => {
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
  });
});

describe("clearFilters", () => {
  it("clears the filters and focuses the search box", () => {
    const calls: string[] = [];
    clearFilters((filters) => calls.push(`update:${JSON.stringify(filters)}`), {
      getElementById: (id) => ({ focus: () => calls.push(`focus:${id}`) }),
    });
    expect(calls).toEqual([
      `update:${JSON.stringify(NO_FILTERS)}`,
      "focus:change-search",
    ]);
  });

  it("does not fail when the search box is missing", () => {
    expect(() =>
      clearFilters(() => undefined, { getElementById: () => null })
    ).not.toThrow();
  });
});
