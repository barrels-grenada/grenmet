import type {
  OpsPicture,
  PictureItemPublic,
  PictureSection,
} from "@barrelsgd/api-client";
import type { PublicWarningsRead } from "@/lib/public-warnings";

/** What the Now view polls: the picture of the API, and the public warnings beside it. */
export interface ScreenPicture extends OpsPicture {
  public_warnings?: PublicWarningsRead;
}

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

/** The place and progress supplied for a desk incident card. */
export function incidentDetails(item: PictureItemPublic): string[] {
  const parts: string[] = [];
  const location = item.location?.trim();
  if (location) parts.push(location);
  const { checks_done: done, checks_total: total } = item;
  if (done != null && total != null && total > 0) {
    parts.push(`${done} of ${total} checks done`);
  }
  return parts;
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

const OFFSET_MS = 4 * 60 * 60 * 1000;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "June",
  "July",
  "Aug",
  "Sept",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * "Thu 24 Dec, 18:00" in Grenada (UTC-4 all year), or "unknown time". Written out
 * here, because the server and the browser can spell a formatted day differently.
 */
export function formatDayTime(iso: string): string {
  const local = new Date(Date.parse(iso) - OFFSET_MS);
  if (Number.isNaN(local.getTime())) return "unknown time";
  const day = `${DAYS[local.getUTCDay()]} ${local.getUTCDate()} ${MONTHS[local.getUTCMonth()]}`;
  return `${day}, ${local.toISOString().slice(11, 16)}`;
}

/**
 * The picture for a wall screen: the ops log keeps its entry count but loses
 * every title and id, so entry text never reaches the wall browser. Real
 * separation also needs a wall-only account without `opslog.entries.read`.
 */
export function redactForWall<T extends OpsPicture>(picture: T): T {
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
