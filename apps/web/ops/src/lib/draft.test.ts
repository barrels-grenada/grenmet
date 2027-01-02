import { afterEach, describe, expect, it, vi } from "vitest";
import { draftCookies, draftFor, seal } from "./draft";

const who = { about: "olg_1", by: "user-a" };

/** A cookie jar holding a hand-made first chunk. */
function crafted(fields: unknown) {
  const value = seal(
    btoa(JSON.stringify({ ...who, reason: "x", fields, at: Date.now() }))
  );
  return (name: string) => (name === "ops_draft0" ? value : undefined);
}

/** The cookies this server writes for a draft, as a jar to read from. */
function written(note = "kept") {
  const jar = new Map(
    draftCookies({ ...who, reason: "This log is archived", fields: { note } })
  );
  return (name: string) => jar.get(name);
}

describe("draftFor", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives nothing to another user or for another log", () => {
    const read = written();
    expect(draftFor(read, who)?.fields.note).toBe("kept");
    expect(draftFor(read, { ...who, by: "user-b" })).toBeNull();
    expect(draftFor(read, { ...who, about: "olg_2" })).toBeNull();
  });

  it("refuses a draft signed more than 300 seconds ago", () => {
    vi.useFakeTimers();
    const read = written();
    vi.advanceTimersByTime(300_000);
    expect(draftFor(read, who)).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(draftFor(read, who)).toBeNull();
  });

  it("keeps a note of the longest allowed length whole", () => {
    const read = written("é".repeat(2000));
    expect(draftFor(read, who)?.fields.note).toBe("é".repeat(2000));
  });

  it("ignores a draft this server did not sign", () => {
    const plain = btoa(
      JSON.stringify({ ...who, reason: "x", fields: { note: "planted" } })
    );
    for (const value of [plain, `${plain}.`, `${plain}.${"A".repeat(43)}=`]) {
      expect(
        draftFor((name) => (name === "ops_draft0" ? value : undefined), who)
      ).toBeNull();
    }
  });

  it("reads back the longest note a cookie set can hold", () => {
    for (const length of [2000, 7000, 7700, 20_000]) {
      const jar = new Map(
        draftCookies({
          ...who,
          reason: "This log is archived",
          fields: { note: "n".repeat(length) },
        })
      );
      expect(draftFor((name) => jar.get(name), who)?.reason).toBe(
        "This log is archived."
      );
    }
  });

  it("never shows a reason it does not know", () => {
    expect(draftFor(crafted({}), who)?.reason).toBe("");
  });

  it("treats a cookie without string fields as no draft", () => {
    for (const fields of [undefined, null, "note", { note: 1 }]) {
      expect(draftFor(crafted(fields), who)).toBeNull();
    }
    expect(draftFor(crafted({ note: "ok" }), who)?.fields.note).toBe("ok");
  });
});

it("keeps a log name and a handover note in the same browser", () => {
  const start = { about: "gaa/log", by: who.by };
  const jar = new Map([
    ...draftCookies({ ...who, fields: { note: "handover note" }, reason: "" }),
    ...draftCookies({
      ...start,
      fields: { name: "Kept log name" },
      reason: "",
    }),
  ]);
  const read = (name: string) => jar.get(name);
  expect(draftFor(read, who)?.fields.note).toBe("handover note");
  expect(draftFor(read, start)?.fields.name).toBe("Kept log name");
  expect(draftFor(read, { ...start, by: "another account" })).toBeNull();
});
