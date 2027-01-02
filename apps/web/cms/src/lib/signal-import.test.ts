import { describe, expect, it } from "vitest";
import { SignalStories } from "../collections/signal";
import { requireMediaFolder } from "./signal-import";

describe("the Signal story import", () => {
  it("does not start without the media folder", () => {
    for (const folder of [undefined, ""])
      expect(() => requireMediaFolder(folder)).toThrow("CMS_MEDIA_DIR");
    expect(() => requireMediaFolder("media")).not.toThrow();
  });
});

describe("a Signal story's source link", () => {
  const sources = SignalStories.fields.find(
    (field) => "name" in field && field.name === "sources"
  );
  const url =
    sources?.type === "array"
      ? sources.fields.find((field) => "name" in field && field.name === "url")
      : undefined;
  const check = (value: string) =>
    (url as { validate: (value: unknown) => unknown }).validate(value);

  it("is held to the shared link rule", () => {
    expect(check("https://example.test/a")).toBe(true);
    expect(check("https://name:word@example.test/")).not.toBe(true);
  });
});
