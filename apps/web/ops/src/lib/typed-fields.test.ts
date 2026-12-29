import { expect, it } from "vitest";
import { typedField } from "./typed-fields";

it("names every field of the vehicle form when it gives a text back", () => {
  for (const [name, label] of [
    ["asset_code", "Asset code"],
    ["home_place", "Where it belongs"],
    ["insurance_until", "Insurance until"],
    ["licence_until", "Licence until"],
    ["registration", "Registration"],
    ["service_due_on", "Service due"],
  ] as const) {
    expect(typedField(name)).toBe(label);
  }
  expect(typedField("shown.home_place")).toBeUndefined();
  expect(typedField("constructor")).toBeUndefined();
});
