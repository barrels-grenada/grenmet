import { describe, expect, it } from "vitest";
import { draftFor } from "./draft";

const who = { about: "olg_1", by: "user-a" };

/** A cookie jar holding a hand-made first chunk. */
function crafted(fields: unknown) {
  const value = btoa(JSON.stringify({ ...who, reason: "x", fields }));
  return (name: string) => (name === "ops_draft0" ? value : undefined);
}

describe("draftFor", () => {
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
