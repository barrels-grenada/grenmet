// Light only: the app has no designed dark palette, and the shared `.dark`
// tokens would turn it into the generic Barrels dark theme (bookings studio is
// the precedent).
export const HR_DEFAULTS = {
  navbar_style: "sticky",
  theme_mode: "light",
} as const;
