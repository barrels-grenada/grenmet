import { PREFERENCE_DEFAULTS } from "@barrelsgd/theme/lib/preferences-config";

/**
 * First-load display preferences. Light only: the console has no dark palette
 * yet (docs/design/admin.md), and "system" would let the shared dark rules show
 * through for a person whose device is dark. The shell's theme switcher and
 * layout controls are off, so nothing can change it.
 */
export const DISPLAY_DEFAULTS = {
  ...PREFERENCE_DEFAULTS,
  theme_mode: "light",
} as const;
