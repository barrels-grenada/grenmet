import { describe, expect, it } from "vitest";
import { noticeFrontMatter } from "@/lib/content-schema";
import { newestNoticesFirst, noticeState } from "@/lib/notices";

const at = (iso: string) => Date.parse(iso);

describe("noticeState", () => {
  const tender = { opens: "2030-03-01", closes: "2030-03-20" };

  it("is upcoming until the opening day starts in Grenada", () => {
    expect(noticeState(tender, at("2030-03-01T03:59:59Z"))).toBe("upcoming");
    expect(noticeState(tender, at("2030-03-01T04:00:00Z"))).toBe("open");
  });

  it("stays open through the whole closing day in Grenada", () => {
    expect(noticeState(tender, at("2030-03-21T03:59:59Z"))).toBe("open");
    expect(noticeState(tender, at("2030-03-21T04:00:00Z"))).toBe("closed");
  });

  it("closes at the closing time when there is one", () => {
    const timed = { ...tender, closesTime: "15:00" };
    expect(noticeState(timed, at("2030-03-20T18:59:59Z"))).toBe("open");
    expect(noticeState(timed, at("2030-03-20T19:00:00Z"))).toBe("closed");
  });

  it("never closes a notice without a closing date", () => {
    expect(
      noticeState({ opens: "2030-03-01" }, at("2040-01-01T00:00:00Z"))
    ).toBe("open");
  });
});

describe("newestNoticesFirst", () => {
  it("sorts by opening date, then by title", () => {
    const sorted = newestNoticesFirst([
      { title: "B", opens: "2030-01-01" },
      { title: "C", opens: "2030-02-01" },
      { title: "A", opens: "2030-01-01" },
    ]);
    expect(sorted.map((notice) => notice.title)).toEqual(["C", "A", "B"]);
  });
});

describe("noticeFrontMatter", () => {
  const valid = {
    content: "",
    title: "Example",
    summary: "Example",
    kind: "tender",
    opens: "2030-03-01",
    closes: "2030-03-20",
  };

  it("accepts a tender with both dates", () => {
    expect(noticeFrontMatter.safeParse(valid).success).toBe(true);
  });

  it.each([
    ["a tender without a closing date", { closes: undefined }],
    ["a closing date before the opening date", { closes: "2030-02-01" }],
    ["a day that does not exist", { closes: "2030-02-30" }],
    [
      "a closing time without a date",
      { kind: "notice", closes: undefined, closesTime: "15:00" },
    ],
  ])("rejects %s", (_name, change) => {
    expect(noticeFrontMatter.safeParse({ ...valid, ...change }).success).toBe(
      false
    );
  });
});
