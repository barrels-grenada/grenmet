import type { OpsPicture, PictureSection } from "@barrelsgd/api-client";

/** Section keys, as the API names them (`opspicture/service.py` SECTIONS). */
export const WARNINGS_SECTION = "aviationmet";

export const SECTION_TITLES: Record<string, string> = {
  aviationmet: "Aerodrome and wind shear warnings",
  incidents: "Incidents",
  opslog: "Ops log",
};

const SEVERE = new Set(["severe", "critical", "extreme"]);

export function isSevere(severity: string): boolean {
  return SEVERE.has(severity.toLowerCase());
}

export function sectionTitle(key: string): string {
  return SECTION_TITLES[key] ?? key;
}

/** The warnings section, or null when the picture has none. */
export function warningsSection(picture: OpsPicture): PictureSection | null {
  return picture.sections.find((s) => s.key === WARNINGS_SECTION) ?? null;
}

/** Newest first; the API already hides ended and lapsed items. */
export function newestFirst<T extends { occurred_at: string }>(
  items: readonly T[]
): T[] {
  return [...items].sort(
    (a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at)
  );
}

/** Wall-clock time in the viewer's zone; "unknown time" for a bad value. */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown time";
  return date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
}
