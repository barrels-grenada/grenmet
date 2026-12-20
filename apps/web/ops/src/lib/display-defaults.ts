import { PREFERENCE_DEFAULTS } from "@barrelsgd/theme/lib/preferences-config";

/**
 * First-load display preferences. Light only: this is a GMS surface, and dark
 * mode is for the public GMS site only (the generic dark palette would also
 * override the GMS brand layer). The shell's theme switcher and layout controls
 * are off, so nothing can change it.
 */
export const DISPLAY_DEFAULTS = {
  ...PREFERENCE_DEFAULTS,
  theme_mode: "light",
} as const;
