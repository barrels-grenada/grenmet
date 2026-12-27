import { describe, expect, it } from "vitest";
import { creoleLessons, phrasebook, searchPhrases } from "@/content/myrote";

describe("MYROTE phrasebook", () => {
  it("shows every phrase with no search", () => {
    expect(searchPhrases("", "all")).toEqual(phrasebook);
  });

  it("finds a phrase typed without its accent, in Creole or English", () => {
    expect(searchPhrases("mesi", "all").map((p) => p.creole)).toEqual([
      "Mèsi a pil.",
    ]);
    expect(searchPhrases(" GOOD morning ", "all").map((p) => p.creole)).toEqual(
      ["Bonjour."]
    );
  });

  it("keeps to the chosen group", () => {
    expect(searchPhrases("", "numbers")).toHaveLength(6);
    expect(searchPhrases("bonjour", "numbers")).toEqual([]);
  });
});

describe("MYROTE lessons", () => {
  it("run in order with their own address and video", () => {
    expect(creoleLessons.map((lesson) => lesson.number)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(new Set(creoleLessons.map((lesson) => lesson.slug)).size).toBe(5);
    expect(new Set(creoleLessons.map((lesson) => lesson.videoId)).size).toBe(5);
  });
});
