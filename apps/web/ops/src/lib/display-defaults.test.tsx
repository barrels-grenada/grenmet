import { ThemeBootScript } from "@barrelsgd/theme/components/theme-boot";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DISPLAY_DEFAULTS } from "./display-defaults";

it("starts light, never following the device's dark mode", () => {
  expect(DISPLAY_DEFAULTS.theme_mode).toBe("light");
});

it("hands the same light default to the boot script", () => {
  const html = renderToStaticMarkup(
    <ThemeBootScript defaults={DISPLAY_DEFAULTS} />
  );
  expect(html).toContain('"theme_mode":"light"');
  expect(html).not.toContain('"theme_mode":"system"');
});
