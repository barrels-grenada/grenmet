import { describe, expect, it } from "vitest";
import { readableAuthorName } from "./author-name";

describe("the author name readers see", () => {
  it.each(["Asha Example", "A. de Example", "Élodie Example"])(
    "shows %j",
    (name) => {
      expect(readableAuthorName(name)).toBe(name);
    }
  );
  it.each([
    "asha",
    "Asha",
    "Asha.Example",
    "asha\tExample",
    "asha\u00A0Example",
    "Asha Example\uFF20example.test",
    "asha.example",
    "asha_3f9a1c",
    "asha Example",
    "asha@example.test",
    "Asha asha@example.test",
    "84",
    "  ",
    "",
    null,
    undefined,
    7,
  ])("leaves out %j", (saved) => {
    expect(readableAuthorName(saved)).toBeNull();
  });
});
