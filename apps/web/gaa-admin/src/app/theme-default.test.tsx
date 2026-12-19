import { ThemeBootScript } from "@barrelsgd/theme/components/theme-boot";
import { PREFERENCE_DEFAULTS } from "@barrelsgd/theme/lib/preferences-config";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("gaa-admin theme default", () => {
  it("follows the device when nothing is stored", () => {
    expect(PREFERENCE_DEFAULTS.theme_mode).toBe("system");
  });

  it("boots with the device default and resolves a stored choice first", () => {
    const { container } = render(<ThemeBootScript />);
    const code = container.querySelector("script")?.innerHTML ?? "";
    expect(code).toContain('"theme_mode":"system"');
    expect(code).toContain('mode === "system"');
  });
});
