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

/** Grenada wall-clock time, or "unknown time" for a bad value. */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown time";
  return date.toLocaleTimeString("en-GB", {
    timeZone: "America/Grenada",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The picture for a wall screen: the ops log keeps its entry count but loses
 * every title and id, so entry text never reaches the wall browser. Real
 * separation also needs a wall-only account without `opslog.entries.read`.
 */
export function redactForWall(picture: OpsPicture): OpsPicture {
  return {
    ...picture,
    sections: picture.sections.map((section) =>
      section.key === "opslog"
        ? {
            ...section,
            items: section.items.map((item, index) => ({
              ...item,
              id: `entry-${index}`,
              title: "",
            })),
          }
        : section
    ),
  };
}
