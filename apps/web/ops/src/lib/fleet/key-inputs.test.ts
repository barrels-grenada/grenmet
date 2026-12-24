import { describe, expect, it } from "vitest";
import {
  changeKeySchema,
  handOverSchema,
  lostSchema,
  signOutSchema,
} from "./key-inputs";

const ID = "1b0e6c1e-6a4e-4e58-9b06-0a3f0f8b9a01";
const REQUEST = "7f0a3f5e-0d64-4f6c-9a51-2f1f0b6a3c11";

describe("who gets a key", () => {
  it("is a colleague, with the date read as Grenada time", () => {
    const form = { due_back_at: "2026-12-24T16:00", holder_user_id: ID };
    expect(signOutSchema.parse({ ...form, request: REQUEST })).toEqual({
      due_back_at: "2026-12-24T16:00:00-04:00",
      note: undefined,
      request: REQUEST,
      who: { holder_user_id: ID },
    });
  });

  it("is a person with a company, never half of that", () => {
    const form = { holder_name: "Visitor", request: REQUEST };
    expect(signOutSchema.safeParse(form).success).toBe(false);
    const both = { ...form, holder_company: "Example" };
    expect(signOutSchema.parse(both).who).toEqual({
      holder_company: "Example",
      holder_name: "Visitor",
    });
  });
});

describe("a handover at the desk", () => {
  const form = {
    custody_id: ID,
    due_back_at: "2026-12-24T16:00",
    holder_user_id: ID,
    request: REQUEST,
    "shown.due_back_at": "2026-12-24T16:00",
  };

  it("leaves the date alone unless it was changed", () => {
    expect(handOverSchema.parse(form)).not.toHaveProperty("due_back_at");
    const emptied = handOverSchema.parse({ ...form, due_back_at: "" });
    expect(emptied.due_back_at).toBeNull();
  });

  it("is refused without the move that the page showed", () => {
    const stale = handOverSchema.safeParse({ ...form, custody_id: "" });
    expect(stale.success).toBe(false);
  });
});

it("reports a key lost that never moved", () => {
  const form = { custody_id: "", reason: "Gone", request: REQUEST };
  expect(lostSchema.parse(form).custody_id).toBeNull();
});

it("never empties what a key opens for somebody who could not read it", () => {
  const form = { note: "New", opens: "", "shown.note": "", "shown.opens": "" };
  expect(changeKeySchema.parse(form)).toEqual({
    changes: { note: "New" },
    seen: { note: null },
  });
});
