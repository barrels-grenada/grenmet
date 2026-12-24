import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { occurredField, occurredWords } from "@/lib/occurred";

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-24T18:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("occurredField", () => {
  it("reads Grenada time and leaves an empty field out", () => {
    expect(occurredField.parse("2026-12-24T13:30")).toBe(
      "2026-12-24T17:30:00.000Z"
    );
    expect(occurredField.parse("")).toBeUndefined();
    expect(occurredField.parse(undefined)).toBeUndefined();
  });

  it("allows a clock a little ahead, and nothing later", () => {
    expect(occurredField.safeParse("2026-12-24T14:05").success).toBe(true);
    const later = occurredField.safeParse("2026-12-24T14:06");
    expect(later.error?.issues[0]?.message).toContain("in the future");
  });

  it.each([
    "0026-12-24T10:00",
    "2016-12-24T10:00",
    "yesterday",
    "2026-12-24",
    "2026-02-30T10:00",
    "2026-12-24T25:00",
  ])("refuses %s", (typed) => {
    expect(occurredField.safeParse(typed).success).toBe(false);
  });
});

describe("occurredWords", () => {
  it("says the time that was typed", () => {
    expect(occurredWords("2026-12-23T08:05")).toBe("23 Dec 2026, 08:05");
    expect(occurredWords("")).toBeNull();
  });
});
