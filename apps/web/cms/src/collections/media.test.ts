import { describe, expect, it } from "vitest";
import { MEDIA_CACHE_CONTROL, Media, mediaResponseHeaders } from "./media";

describe("Media", () => {
  const check = (name: string, value: unknown, siblingData = {}) => {
    const field = Media.fields.find((f) => "name" in f && f.name === name) as {
      validate: (value: unknown, options: unknown) => true | string;
    };
    return field.validate(value, { siblingData });
  };

  it("takes only web addresses as a picture's links", () => {
    for (const name of ["sourceUrl", "licenceUrl"]) {
      expect(check(name, "")).toBe(true);
      expect(check(name, "https://example.test/a")).toBe(true);
      expect(check(name, "javascript:alert(1)")).not.toBe(true);
    }
  });

  it("asks for the name of a linked licence", () => {
    const linked = { licenceUrl: "https://example.test/l" };
    expect(check("licenceName", "", linked)).not.toBe(true);
    expect(check("licenceName", "CC BY 4.0", linked)).toBe(true);
    expect(check("licenceName", "")).toBe(true);
    expect(check("licenceName", "x".repeat(61))).not.toBe(true);
  });

  it("asks for the link of a named licence", () => {
    expect(check("licenceUrl", "", { licenceName: "CC BY 4.0" })).not.toBe(
      true
    );
  });

  it("lets browsers keep public media files instead of downloading them every visit", () => {
    const headers = mediaResponseHeaders({
      headers: new Headers({ "Content-Type": "image/jpeg" }),
    });
    expect(headers.get("Cache-Control")).toBe(MEDIA_CACHE_CONTROL);
    expect(MEDIA_CACHE_CONTROL).toContain("public");
    expect(headers.get("Content-Type")).toBe("image/jpeg");
  });

  it("applies the header to every file the collection serves", () => {
    const upload = Media.upload;
    expect(typeof upload === "object" && upload.modifyResponseHeaders).toBe(
      mediaResponseHeaders
    );
  });
});
