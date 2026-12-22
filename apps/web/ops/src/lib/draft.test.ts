import { describe, expect, it } from "vitest";
import { draftCookies, draftFor, seal } from "./draft";

const who = { about: "olg_1", by: "user-a" };

/** A cookie jar holding a hand-made first chunk. */
function crafted(fields: unknown) {
  const value = seal(btoa(JSON.stringify({ ...who, reason: "x", fields })));
  return (name: string) => (name === "ops_draft0" ? value : undefined);
}

describe("draftFor", () => {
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
        "This log is archived"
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
