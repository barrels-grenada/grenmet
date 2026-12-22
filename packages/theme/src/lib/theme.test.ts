import { describe, expect, it } from "vitest";
import {
  LAYOUT_CRITICAL_KEYS,
  PREFERENCE_DEFAULTS,
  PREFERENCE_PERSISTENCE,
} from "./preferences-config";
import {
  THEME_MODE_VALUES,
  THEME_PRESET_OPTIONS,
  THEME_PRESET_VALUES,
} from "./theme";

const OKLCH = /^oklch\(/u;

describe("theme options", () => {
  it("offers light, dark and system, in that order", () => {
    expect(THEME_MODE_VALUES).toEqual(["light", "dark", "system"]);
  });

  it("keeps the stored preset values that saved preferences rely on", () => {
    expect(THEME_PRESET_VALUES).toEqual([
      "default",
      "brutalist",
      "soft-pop",
      "tangerine",
    ]);
  });

  it("gives every preset a label and a swatch for both modes", () => {
    for (const preset of THEME_PRESET_OPTIONS) {
      expect(preset.label.trim()).not.toBe("");
      expect(preset.primary.light).toMatch(OKLCH);
      expect(preset.primary.dark).toMatch(OKLCH);
    }
  });
});

describe("preference defaults", () => {
  it("follows the device by default", () => {
    expect(PREFERENCE_DEFAULTS.theme_mode).toBe("system");
  });

  it("starts on the brand preset", () => {
    expect(PREFERENCE_DEFAULTS.theme_preset).toBe("default");
  });

  it("never persists layout-critical keys in local storage", () => {
    for (const key of LAYOUT_CRITICAL_KEYS) {
      expect(PREFERENCE_PERSISTENCE[key]).not.toBe("localStorage");
    }
  });
});
