// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DRAFT_MAX_AGE_MS,
  deleteDrafts,
  draftKeys,
  draftSlot,
  sweepDrafts,
  useKeepDraft,
} from "./draft";

const parse = (value: unknown) => (typeof value === "string" ? value : null);
const slotOf = (userId: string | null, scope = "form") =>
  draftSlot({ app: "app", parse, scope, storage: localStorage, userId });

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("drafts", () => {
  it("come back for the same person and form only", () => {
    slotOf("ann").write("12.50");
    expect(slotOf("ann").read()).toBe("12.50");
    expect(slotOf("ben").read()).toBeNull();
    expect(slotOf("ann", "other").read()).toBeNull();
  });

  it("are not kept while nobody is known, and never throw without storage", () => {
    slotOf(null).write("x");
    expect(localStorage).toHaveLength(0);
    const none = draftSlot({
      app: "app",
      parse,
      scope: "form",
      storage: null,
      userId: "ann",
    });
    none.write("x");
    expect(none.read()).toBeNull();
    expect(draftKeys(null, "app")).toEqual([]);
  });

  it("are gone after a working day, and swept when the app opens", () => {
    vi.useFakeTimers();
    slotOf("ann").write("old");
    localStorage.setItem("app.draft.ann.broken", "{");
    vi.advanceTimersByTime(DRAFT_MAX_AGE_MS + 1);
    slotOf("ben").write("new");
    expect(slotOf("ann").read()).toBeNull();
    sweepDrafts(localStorage, "app");
    expect(draftKeys(localStorage, "app")).toEqual(["app.draft.ben.form"]);
  });

  it("refuse a value this version cannot use", () => {
    localStorage.setItem(
      "app.draft.ann.form",
      JSON.stringify({ savedAt: Date.now(), value: { old: "shape" } })
    );
    expect(slotOf("ann").read()).toBeNull();
  });

  it("are deleted for one person and stay for the others", () => {
    slotOf("ann").write("a");
    slotOf("ben").write("b");
    localStorage.setItem("app.session", "token");
    deleteDrafts(localStorage, draftKeys(localStorage, "app", "ann"));
    expect(slotOf("ann").read()).toBeNull();
    expect(slotOf("ben").read()).toBe("b");
    expect(localStorage.getItem("app.session")).toBe("token");
  });

  it("follow the form, and an empty form deletes its draft", () => {
    const slot = slotOf("ann");
    function Form({ value }: { readonly value: string | null }) {
      useKeepDraft(slot, value);
      return null;
    }
    const { rerender } = render(<Form value="1" />);
    rerender(<Form value="12" />);
    expect(slot.read()).toBe("12");
    rerender(<Form value={null} />);
    expect(localStorage).toHaveLength(0);
  });
});
