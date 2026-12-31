import type { HomeSectionKey } from "@barrelsgd/gms/home-sections";
import { HOME_SECTIONS } from "@barrelsgd/gms/home-sections";
import { expect, expectTypeOf, it } from "vitest";
import type { Homepage as SavedHomepage } from "../payload-types";
import { Homepage } from "./homepage";

it("offers exactly the sections that the weather site can hide", () => {
  const field = Homepage.fields.find(
    (entry) => "name" in entry && entry.name === "hiddenSections"
  );
  expect(field).toMatchObject({ hasMany: true, options: HOME_SECTIONS });
});

it("saves the same keys", () => {
  type Saved = NonNullable<SavedHomepage["hiddenSections"]>[number];
  expectTypeOf<Saved>().toEqualTypeOf<HomeSectionKey>();
});
