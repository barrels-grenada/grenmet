import type { CollectionConfig } from "payload";
import { describe, expect, it } from "vitest";
import { DeskUpdates } from "../collections/desk-updates";
import { Discover } from "../collections/discover";
import { LivePosts } from "../collections/live-posts";
import { Media } from "../collections/media";
import { Questions } from "../collections/questions";
import { ReportNotes } from "../collections/report-notes";
import { Stories } from "../collections/stories";
import { feedRead } from "./reader-fields";
import { limitCmsReaderSort, limitReaderSort } from "./reader-sort";

const run = (
  sort: unknown,
  {
    context,
    overrideAccess,
    user,
  }: { context?: object; overrideAccess?: boolean; user?: unknown } = {}
) =>
  limitReaderSort({
    args: { sort },
    overrideAccess,
    req: { context, user },
  } as unknown as Parameters<typeof limitReaderSort>[0]);

describe("the order a signed-out request may ask for", () => {
  it.each([undefined, "", "-publishedAt", "id", ["updatedAt", "-publishedAt"]])(
    "allows %j",
    (sort) => {
      expect(run(sort)).toBeUndefined();
    }
  );
  it.each([
    "authorName",
    "-authorName",
    "createdAt",
    "featuredOrder",
    "author",
    "author.email",
    "authorName.x",
    "author__email__x",
    "--publishedAt",
    "publishedAt,authorName",
    ["-publishedAt", "status"],
    { 0: "authorName" },
  ])("refuses %j", (sort) => {
    expect(() => run(sort)).toThrow("Sort by one of");
  });
  it("limits a signed-in account without weather keys", () => {
    const user = { id: 2, permissionKeys: ["cms.signal.write"] };
    expect(() => run("authorName", { user })).toThrow("Sort by one of");
  });
  it("does not limit staff, the public feeds or server-side reads", () => {
    expect(run("featuredOrder", feedRead())).toBeUndefined();
    expect(
      run("authorName", {
        user: { id: 1, permissionKeys: ["cms.article.create"] },
      })
    ).toBeUndefined();
    expect(run("authorName", { overrideAccess: true })).toBeUndefined();
  });
  it.each<CollectionConfig>([
    DeskUpdates,
    Discover,
    LivePosts,
    Questions,
    ReportNotes,
    Stories,
  ])("covers $slug", ({ hooks }) => {
    expect(hooks?.beforeOperation).toEqual([limitReaderSort]);
  });
});

describe("the order Signal's staff may ask for", () => {
  it("is limited on files for a signed-out request", () => {
    expect(Media.hooks?.beforeOperation).toEqual([limitCmsReaderSort]);
  });

  const ask = (hook: typeof limitReaderSort, sort: string) =>
    hook({
      args: { sort },
      req: { context: {}, user: { permissionKeys: ["cms.signal.write"] } },
    } as unknown as Parameters<typeof limitReaderSort>[0]);

  it("is any on Signal's collections and on files", () => {
    expect(ask(limitCmsReaderSort, "title")).toBeUndefined();
    expect(ask(limitCmsReaderSort, "-status")).toBeUndefined();
  });

  it("is a reader's on the weather service's collections", () => {
    expect(() => ask(limitReaderSort, "title")).toThrow("Sort by one of");
  });
});
