import type { SanitizedConfig } from "payload";
import { describe, expect, it } from "vitest";
import { pickerIgnoresSelector } from "./tenants";

describe("the publication selector and the file picker", () => {
  const narrowed = { tenant: { equals: 2 } };
  const config = pickerIgnoresSelector({
    collections: [{ slug: "media", admin: { baseFilter: () => narrowed } }],
  } as unknown as SanitizedConfig);
  const ask = (referer?: string) =>
    config.collections[0]?.admin.baseFilter?.({
      req: { headers: new Headers(referer ? { referer } : {}) },
    } as never);

  it("narrows the media library", () => {
    expect(ask("http://localhost/admin/collections/media")).toEqual(narrowed);
    expect(ask()).toEqual(narrowed);
  });

  it.each(["collections/desk-updates/1", "globals/card-pictures"])(
    "leaves the picker on %s to the field's own filter",
    (page) => {
      expect(ask(`http://localhost/admin/${page}`)).toBeNull();
    }
  );
});
