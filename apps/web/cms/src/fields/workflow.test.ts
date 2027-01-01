import { describe, expect, it } from "vitest";
import {
  checkSiteTime,
  checkTakeOff,
  enforceReview,
  firstPublishedAt,
  stampPublication,
} from "./workflow";

describe("scheduled show and take-off times", () => {
  const now = new Date("2026-10-29T12:00:00.000Z");
  it("dates a future show-from time at that time, otherwise now", () => {
    expect(firstPublishedAt("2026-10-29T18:00:00.000Z", now)).toBe(
      "2026-10-29T18:00:00.000Z"
    );
    expect(firstPublishedAt("2026-10-29T08:00:00.000Z", now)).toBe(
      now.toISOString()
    );
    expect(firstPublishedAt(undefined, now)).toBe(now.toISOString());
  });
  it("needs the take-off time after the show-from time", () => {
    expect(
      checkTakeOff("2026-10-30T00:00:00.000Z", "2026-10-29T18:00:00.000Z")
    ).toBe(true);
    expect(
      checkTakeOff("2026-10-29T18:00:00.000Z", "2026-10-29T18:00:00.000Z")
    ).toBe("Take it off after the time it shows from.");
    expect(checkTakeOff(undefined, "2026-10-29T18:00:00.000Z")).toBe(true);
    for (const value of [0, 1, true, "soon"])
      expect(checkTakeOff(value, null)).toBe("Give a date and time.");
    for (const check of [checkSiteTime, (v: string) => checkTakeOff(v, null)])
      expect(check("0049-01-01T00:00:00.000Z")).toBe(
        "Give a year from 2000 to 9999."
      );
    expect(checkTakeOff("2026-10-30T00:00:00.000Z", null)).toBe(true);
  });
  it("stamps a new publication with its scheduled start", () => {
    // Always in the future: a fixed date stops being a scheduled start once
    // the clock passes it, and the hook then stamps "now" instead.
    const publishAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const data = stampPublication({
      data: { status: "published", publishAt },
      operation: "create",
      req: { user: { id: 3 } },
    } as never);
    expect(data).toMatchObject({ publishedAt: publishAt, author: 3 });
  });
});

describe("the author name saved on a post", () => {
  const stamp = (args: Record<string, unknown>) =>
    stampPublication({ data: { status: "draft" }, ...args } as never);
  const account = { id: 3, username: "asha.example", email: "a@example.test" };

  it("is the name the API gives for the author", () => {
    const user = { ...account, shownName: "Asha Example" };
    expect(stamp({ operation: "create", req: { user } })).toMatchObject({
      authorName: "Asha Example",
    });
  });
  it("is empty with no name, never the username or address", () => {
    for (const shownName of [null, undefined, " "])
      expect(
        stamp({ operation: "create", req: { user: { ...account, shownName } } })
      ).toMatchObject({ authorName: null });
  });
  it("does not change when someone else edits the post", () => {
    const user = { ...account, id: 4, shownName: "Kim Example" };
    for (const authorName of ["Asha Example", "asha.example", null])
      expect(
        stamp({
          operation: "update",
          originalDoc: { author: 3, authorName },
          req: { user },
        })
      ).toMatchObject({ author: 3, authorName });
  });
});

const hook = enforceReview("cms.publish.stories");
const run = (data: Record<string, unknown>, original: unknown, user: unknown) =>
  hook({ data, originalDoc: original, req: { user } } as never);

describe("review before publication", () => {
  const publisher = { id: 1, permissionKeys: ["cms.publish.stories"] };
  it("needs the section's publish key", () => {
    expect(() =>
      run(
        { status: "published" },
        { status: "review" },
        {
          id: 2,
          permissionKeys: ["cms.publish.desk-updates"],
        }
      )
    ).toThrow("permission");
    expect(
      run({ status: "published" }, { status: "review" }, publisher)
    ).toEqual({
      status: "published",
    });
  });
  it("needs a review step first and a signed-in user", () => {
    expect(() =>
      run({ status: "published" }, { status: "draft" }, publisher)
    ).toThrow("review");
    expect(() => run({ status: "draft" }, undefined, null)).toThrow("Sign in");
  });
});
