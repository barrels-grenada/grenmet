import { expect, it } from "vitest";
import { isAboveGreen } from "./alert-level";

it("flags old alerts above green but not green, empty or forecasts", () => {
  expect(isAboveGreen("marine", "Yellow")).toBe(true);
  expect(isAboveGreen("heat", "Orange")).toBe(true);
  expect(isAboveGreen("marine", "Green")).toBe(false);
  expect(isAboveGreen("marine", "")).toBe(false);
  expect(isAboveGreen("morning", "Yellow")).toBe(false);
});

it("flags a Watch or Warning bulletin purpose even at green", () => {
  expect(isAboveGreen("marine", "Green", "Watch")).toBe(true);
  expect(isAboveGreen("heat", "Green", "Warning")).toBe(true);
  expect(isAboveGreen("heat", undefined, "Warning")).toBe(true);
  expect(isAboveGreen("marine", "Green", "Advisory")).toBe(false);
  expect(isAboveGreen("marine", "Green", "All clear")).toBe(false);
  expect(isAboveGreen("marine", "Green", undefined)).toBe(false);
  expect(isAboveGreen("morning", "Green", "Warning")).toBe(false);
});
