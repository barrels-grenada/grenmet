import { describe, expect, it, vi } from "vitest";
import { publicationEvents, recordPublication } from "./publication-log";

const NOW = new Date("2026-10-29T12:00:00.000Z");
const LATER = "2026-10-29T18:00:00.000Z";

describe("which changes a save records", () => {
  it("records going live when a draft is published", () => {
    expect(
      publicationEvents({ status: "review" }, { status: "published" }, NOW)
    ).toEqual([{ action: "published", scheduledFor: null }]);
  });
  it("records a future show-from time as a scheduled publish", () => {
    expect(
      publicationEvents(
        { status: "review" },
        { status: "published", publishAt: LATER },
        NOW
      )
    ).toEqual([{ action: "scheduled-publish", scheduledFor: LATER }]);
  });
  it("records taking an item down", () => {
    expect(
      publicationEvents({ status: "published" }, { status: "draft" }, NOW)
    ).toEqual([{ action: "unpublished", scheduledFor: null }]);
  });
  it("records a new future take-off time, once", () => {
    const after = { status: "published", unpublishAt: LATER };
    expect(publicationEvents({ status: "published" }, after, NOW)).toEqual([
      { action: "scheduled-unpublish", scheduledFor: LATER },
    ]);
    expect(
      publicationEvents({ status: "published", unpublishAt: LATER }, after, NOW)
    ).toEqual([]);
  });
  it("records nothing for an ordinary edit of a published item", () => {
    expect(
      publicationEvents(
        { status: "published" },
        { status: "published", publishAt: null },
        NOW
      )
    ).toEqual([]);
  });
  it("records nothing for a draft that stays a draft", () => {
    expect(publicationEvents(undefined, { status: "draft" }, NOW)).toEqual([]);
  });
});

describe("changes made by dates alone", () => {
  const PAST = "2026-10-29T06:00:00.000Z";
  const live = { status: "published" };
  const down = [{ action: "unpublished", scheduledFor: null }];
  const up = [{ action: "published", scheduledFor: null }];

  it("records a take-off time already past as taking it down", () => {
    expect(
      publicationEvents(live, { ...live, unpublishAt: PAST }, NOW)
    ).toEqual(down);
  });
  it("records clearing a past take-off time as going live again", () => {
    expect(
      publicationEvents({ ...live, unpublishAt: PAST }, live, NOW)
    ).toEqual(up);
  });
  it("records moving a live item's show-from time ahead", () => {
    expect(publicationEvents(live, { ...live, publishAt: LATER }, NOW)).toEqual(
      [...down, { action: "scheduled-publish", scheduledFor: LATER }]
    );
  });
  it("records bringing a planned item forward", () => {
    expect(publicationEvents({ ...live, publishAt: LATER }, live, NOW)).toEqual(
      up
    );
  });
});

describe("the publication record hook", () => {
  it("writes one record in the same transaction, naming the editor", async () => {
    const create = vi.fn().mockResolvedValue({});
    const findByID = vi.fn();
    const req = {
      user: { id: 7 },
      payload: { create, findByID },
    };
    const hook = recordPublication("stories", "title");
    const doc = {
      id: 42,
      title: "Season preparation",
      slug: "stories/2026/10/season-preparation",
      status: "published",
    };
    findByID.mockResolvedValue(doc);
    await hook({
      doc,
      previousDoc: { status: "review" },
      req,
    } as never);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      collection: "publication-log",
      overrideAccess: true,
      req,
      data: {
        action: "published",
        scheduledFor: null,
        collection: "stories",
        documentId: "42",
        title: "Season preparation",
        actor: 7,
      },
    });
  });
  it("names the item by its slug when it has no title, and records no one for a scheduled job", async () => {
    const create = vi.fn().mockResolvedValue({});
    const hook = recordPublication("questions", "question");
    const doc = { id: 5, slug: "questions/why", status: "draft" };
    await hook({
      doc,
      previousDoc: { status: "published" },
      req: { payload: { create, findByID: vi.fn().mockResolvedValue(doc) } },
    } as never);
    expect(create.mock.calls[0]?.[0].data).toMatchObject({
      action: "unpublished",
      title: "questions/why",
      actor: null,
    });
  });
});
