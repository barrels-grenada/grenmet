import { describe, expect, it } from "vitest";
import {
  addNote,
  answerNotes,
  notDoneNote,
  readNotDoneNotes,
} from "./not-done";

const NOW = new Date("2026-12-27T09:00:00Z");
const ALERT = "/api/v1/cap/alerts/{id}";
const A = "0a000000-0000-4000-8000-00000000000a";
const B = "0b000000-0000-4000-8000-00000000000b";

const about = (action: string, id: string, now = NOW) =>
  notDoneNote(`${ALERT}/${action}`, now, id) ?? "";
const titles = (value: string) =>
  readNotDoneNotes(value, NOW).map(({ alertId, title }) => [alertId, title]);

describe("the note about a refused action", () => {
  it.each([
    [`${ALERT}/emergency-publish`, "The emergency publish was not done"],
    [`${ALERT}/cancel`, "The cancellation was not done"],
    [`${ALERT}/submit`, "The submission was not done"],
    [`${ALERT}/approve`, "The approval was not done"],
    [`${ALERT}/expire`, "The expiry was not done"],
    [`${ALERT}/publish`, "The publish was not done"],
    [`${ALERT}/reviews`, "Your last action was not done"],
    [ALERT, "Your last action was not done"],
  ])("comes back in words for %s", (template, title) => {
    const at = NOW.toISOString();
    expect(readNotDoneNotes(notDoneNote(template, NOW, A) ?? "", NOW)).toEqual([
      { alertId: A, at, title },
    ]);
    expect(readNotDoneNotes(notDoneNote(template, NOW) ?? "", NOW)).toEqual([
      { alertId: null, at, title },
    ]);
  });

  it("is ignored after two minutes, and when it is from well after now", () => {
    const note = notDoneNote(ALERT, NOW) ?? "";
    const at = (seconds: number) =>
      readNotDoneNotes(note, new Date(NOW.getTime() + seconds * 1000));
    expect(at(120)).toHaveLength(1);
    expect(at(121)).toHaveLength(0);
    expect(at(-5)).toHaveLength(1);
    expect(at(-6)).toHaveLength(0);
  });

  it("is not left for the check that a page runs by itself", () => {
    expect(notDoneNote(`${ALERT}/validate`, NOW)).toBeNull();
  });

  it.each([
    "",
    "cancel",
    "cancel.",
    "cancel.x",
    "constructor.1",
    "other.9e99",
    `cancel.${NOW.getTime()}.../../profiles`,
  ])("is ignored when it reads %j", (note) => {
    expect(readNotDoneNotes(note, NOW)).toEqual([]);
  });
});

describe("two warnings at once", () => {
  const both = addNote(about("publish", A), about("cancel", B), NOW);

  it("keep a note each", () => {
    expect(titles(both)).toEqual([
      [A, "The publish was not done"],
      [B, "The cancellation was not done"],
    ]);
  });

  it("are answered one by one", () => {
    expect(titles(answerNotes(both, about("publish", B)))).toEqual([
      [A, "The publish was not done"],
    ]);
    expect(answerNotes(about("publish", A), about("approve", A))).toBe("");
  });

  it("are not answered by a save, and a refused save does not hide a refused step", () => {
    expect(answerNotes(both, about("reviews", A))).toBe(both);
    expect(addNote(both, about("reviews", A), NOW)).toBe(both);
    expect(titles(addNote(both, about("approve", A), NOW))).toEqual([
      [B, "The cancellation was not done"],
      [A, "The approval was not done"],
    ]);
  });

  it("make room for the newest", () => {
    let kept = "";
    for (const digit of ["1", "2", "3", "4", "5"])
      kept = addNote(kept, about("publish", A.replace("0a", `0${digit}`)), NOW);
    expect(titles(kept)).toHaveLength(4);
    expect(kept).not.toContain("01000000");
  });
});
