import { describe, expect, it } from "vitest";
import { DISPLAY_DEFAULTS } from "./display-defaults";

describe("display defaults", () => {
  it("is light only, so no dark palette can show through", () => {
    expect(DISPLAY_DEFAULTS.theme_mode).toBe("light");
  });
});
