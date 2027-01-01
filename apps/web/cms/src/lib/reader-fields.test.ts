import type { CollectionConfig, Field } from "payload";
import { describe, expect, it } from "vitest";
import { DeskUpdates } from "../collections/desk-updates";
import { Discover } from "../collections/discover";
import { LivePosts } from "../collections/live-posts";
import { Questions } from "../collections/questions";
import { ReportNotes } from "../collections/report-notes";
import { Stories } from "../collections/stories";
import type { EditorialSlug } from "./reader-fields";
import { feedRead, limitReaderFields, READER_FIELDS } from "./reader-fields";

const COLLECTIONS: CollectionConfig[] = [
  DeskUpdates,
  Discover,
  LivePosts,
  Questions,
  ReportNotes,
  Stories,
];

/** The fields with a name, also inside a row. No other container may stay unnoticed. */
function named(fields: Field[]) {
  const found = fields
    .flatMap((field) => (field.type === "row" ? field.fields : [field]))
    .filter((field) => field.type !== "ui");
  for (const field of found)
    if (!("name" in field) || field.type === "blocks")
      throw new Error(`These tests do not look inside ${field.type} fields`);
  return found;
}

async function readable(fields: Field[], req: object): Promise<string[]> {
  const names: string[] = [];
  for (const field of named(fields)) {
    if (!("name" in field)) continue;
    const read = field.access?.read;
    if (!read || (await read({ req } as never))) names.push(field.name);
  }
  return names.sort();
}

describe.each(COLLECTIONS)("who reads the fields of $slug", (collection) => {
  const { fields } = collection;
  const all = named(fields).flatMap((field) =>
    "name" in field ? [field.name] : []
  );

  it("gives a signed-out request the listed fields and no others", async () => {
    const listed = READER_FIELDS[collection.slug as EditorialSlug];
    expect(await readable(fields, {})).toEqual([...listed].sort());
    // Only a feed's own context counts, whatever else a request carries.
    expect(
      await readable(fields, { context: {}, query: feedRead().context })
    ).toEqual([...listed].sort());
  });
  it("gives staff every field, and a feed all but the author's account", async () => {
    expect(
      await readable(fields, {
        user: { id: 1, permissionKeys: ["cms.article.create"] },
      })
    ).toEqual([...all].sort());
    expect(await readable(fields, feedRead())).toEqual(
      all.filter((name) => name !== "author").sort()
    );
  });
});

describe("a field added later", () => {
  // A listed group or list is given whole, so what it holds is listed here.
  const HOLDS: Record<string, string[]> = {
    relatedLinks: ["category", "isMain", "title", "url"],
    questions: ["correct", "explanation", "options", "prompt"],
    options: ["text"],
    scienceCheck: ["checked", "checkedAt"],
  };
  it.each(COLLECTIONS)(
    "shows up in a list or group of $slug",
    async ({ fields }) => {
      const check = async (inside: Field[]) => {
        for (const field of named(inside)) {
          if (!("fields" in field && "name" in field)) continue;
          if (!(await readable([field], {})).length) continue;
          expect([field.name, await readable(field.fields, {})]).toEqual([
            field.name,
            HOLDS[field.name],
          ]);
          await check(field.fields);
        }
      };
      await check(fields);
    }
  );
  it("cannot go unnoticed in a container these tests do not know", () => {
    const remark: Field = { name: "deskRemark", type: "text" };
    for (const container of [
      { type: "collapsible", label: "Desk", fields: [remark] },
      { type: "tabs", tabs: [{ label: "Desk", fields: [remark] }] },
      { type: "row", fields: [{ type: "row", fields: [remark] }] },
      { type: "blocks", name: "parts", blocks: [] },
    ] satisfies Field[])
      expect(() => named([container])).toThrow("do not look inside");
  });
  it("stays with staff until it is listed, also inside a row", async () => {
    const added = limitReaderFields("stories", [
      { name: "title", type: "text" },
      { name: "deskRemark", type: "text" },
      { type: "row", fields: [{ name: "rowRemark", type: "text" }] },
    ]);
    expect(await readable(added, {})).toEqual(["title"]);
  });
  it("cannot hide in a container the list does not know", () => {
    const remark: Field = { name: "deskRemark", type: "text" };
    expect(() =>
      limitReaderFields("stories", [
        { type: "collapsible", label: "Desk", fields: [remark] },
      ])
    ).toThrow("collapsible");
    expect(() =>
      limitReaderFields("stories", [
        { type: "tabs", tabs: [{ label: "Desk", fields: [remark] }] },
      ])
    ).toThrow("tabs");
  });
});
