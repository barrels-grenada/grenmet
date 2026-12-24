import { describe, expect, it } from "vitest";
import { slugPart } from "./slug";

describe("slugPart", () => {
  it.each([
    ["The strongest El Niño on record", "the-strongest-el-nino-on-record"],
    ["Météo à Carriacou", "meteo-a-carriacou"],
    ["  St. George's: rain & wind!  ", "st-george-s-rain-wind"],
    [undefined, ""],
  ])("turns %s into %s", (title, address) => {
    expect(slugPart(title)).toBe(address);
  });
});
