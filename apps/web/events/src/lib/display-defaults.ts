import { PREFERENCE_DEFAULTS } from "@barrelsgd/theme/lib/preferences-config";

/**
 * First-load display preferences for the organiser console. Light only: the
 * Events lane has no dark palette (docs/design/events.md), and the generic
 * "system" default would turn the shared dark rules on for dark-OS devices over
 * the lane's colours. The shell's theme switcher and layout controls are off,
 * so nothing can change it.
 */
export const DISPLAY_DEFAULTS = {
  ...PREFERENCE_DEFAULTS,
  theme_mode: "light",
} as const;
