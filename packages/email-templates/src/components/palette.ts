/**
 * Every colour of the emails, by role. Mail programs read no CSS variables, so the
 * templates write these values inline. After a change, `scripts/docs/email-palette.test.mjs`
 * names each fallback copy and document that must follow. Official warning colours do
 * not belong here: they come from `packages/gms`.
 */
export const emailPalette = {
  page: "#f3f8fc",
  card: "#ffffff",
  ink: "#0b132b",
  body: "#374151",
  muted: "#6b7280",
  secondaryText: "#4b5563",
  divider: "#d0d5dd",
  detailDivider: "#e5e7eb",
  clientAccent: "#0b132b",
  // The light action copies are maintained by design-system-sync.mjs.
  accentDefault: "#0a66ff",
  onAction: "#ffffff",
  mutedChipBackground: "#e5e7eb",
  mutedChipText: "#111827",
  codeBackground: "#f3f4f6",
  alertAction: "#0b63ee",
  letterFrame: "#e8edf3",
  letterBorder: "#cbd5e1",
  letterAction: "#0a66ff",
  newsletterAlertBorder: "#b91c1c",
  testNoticeBackground: "#fff7ed",
  testNoticeBorder: "#f59e0b",
  testNoticeText: "#7c2d12",
} as const;
