import { describe, expect, it } from "vitest";
import {
  BINGO_BALLS,
  DEFAULT_SNAPSHOT,
  isScreenState,
  validateBingoCall,
} from "./bingo-state";

const PRIVATE_NAMES = /mbia|alicia/iu;

describe("validateBingoCall", () => {
  it("accepts a bare number and names its letter", () => {
    expect(validateBingoCall("52")).toEqual({
      valid: true,
      call: "G-52",
      number: 52,
    });
  });

  it("accepts a lettered call with or without the dash", () => {
    expect(validateBingoCall("g52")).toMatchObject({
      valid: true,
      call: "G-52",
    });
    expect(validateBingoCall(" B-7 ")).toMatchObject({
      valid: true,
      call: "B-7",
    });
  });

  it("rejects empty, malformed and out-of-range calls", () => {
    expect(validateBingoCall("")).toMatchObject({ valid: false });
    expect(validateBingoCall("banana")).toMatchObject({ valid: false });
    expect(validateBingoCall("76")).toMatchObject({ valid: false });
    expect(validateBingoCall("0")).toMatchObject({ valid: false });
  });

  it("rejects a letter that does not match the number", () => {
    expect(validateBingoCall("B-52")).toMatchObject({
      valid: false,
      error: expect.stringContaining("G-52"),
    });
  });

  it("rejects a number already called", () => {
    expect(validateBingoCall("52", ["G-52"])).toMatchObject({ valid: false });
  });
});

describe("bingo data", () => {
  it("has 75 balls, 15 under each letter", () => {
    expect(BINGO_BALLS).toHaveLength(75);
    expect(BINGO_BALLS.filter((ball) => ball.letter === "O")).toHaveLength(15);
  });

  it("starts on a known screen and carries no real person or client", () => {
    expect(isScreenState(DEFAULT_SNAPSHOT.screen)).toBe(true);
    expect(JSON.stringify(DEFAULT_SNAPSHOT)).not.toMatch(PRIVATE_NAMES);
  });
});
