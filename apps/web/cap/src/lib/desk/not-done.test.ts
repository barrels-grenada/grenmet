import { describe, expect, it } from "vitest";
import { isWarningNote, notDoneNote, readNotDoneNote } from "./not-done";

const NOW = new Date("2026-12-27T09:00:00Z");
const ALERT = "/api/v1/cap/alerts/{id}";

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
    const note = notDoneNote(template, NOW) ?? "";
    expect(readNotDoneNote(note, NOW)).toEqual({
      at: NOW.toISOString(),
      title,
    });
    expect(isWarningNote(note)).toBe(!title.startsWith("Your last"));
  });

  it("is ignored after two minutes, and when it is from well after now", () => {
    const note = notDoneNote(ALERT, NOW) ?? "";
    const at = (seconds: number) =>
      readNotDoneNote(note, new Date(NOW.getTime() + seconds * 1000));
    expect(at(120)).not.toBeNull();
    expect(at(121)).toBeNull();
    expect(at(-5)).not.toBeNull();
    expect(at(-6)).toBeNull();
  });

  it("is not left for the check that a page runs by itself", () => {
    expect(notDoneNote(`${ALERT}/validate`, NOW)).toBeNull();
  });

  it.each(["", "cancel", "cancel.", "cancel.x", "constructor.1", "other.9e99"])(
    "is ignored when it reads %j",
    (note) => {
      expect(readNotDoneNote(note, NOW)).toBeNull();
    }
  );
});
