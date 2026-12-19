import type { WeatherImage } from "@barrelsgd/api-client";
import type { ImagesBySynoptic } from "@/db/wxwatch/queries";

/** Synoptic slots WxWatch collects per image source in a UTC day. */
export const SYNOPTIC_SLOTS = 8;

export interface ImagerySummary {
  captured: number;
  expected: number;
  latest: WeatherImage | null;
  sources: number;
}

/** Coverage for the day: how many synoptic slots actually hold an image, and
 *  the most recent frame across every source. */
export function summarizeImagery(groups: ImagesBySynoptic): ImagerySummary {
  const images = groups.flatMap((group) =>
    Object.values(group.synopticImages).filter(
      (image): image is WeatherImage => image !== null
    )
  );

  const latest = images.reduce<WeatherImage | null>((newest, image) => {
    if (!image.observationTime) {
      return newest;
    }
    if (!newest?.observationTime) {
      return image;
    }
    return new Date(image.observationTime) > new Date(newest.observationTime)
      ? image
      : newest;
  }, null);

  return {
    captured: images.length,
    expected: groups.length * SYNOPTIC_SLOTS,
    latest,
    sources: groups.length,
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Compact age label for a timestamp — "just now", "12 min ago", "3 h ago". */
export function relativeTime(
  value: Date | string | null | undefined,
  now: number = Date.now()
): string {
  if (!value) {
    return "Unknown";
  }
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) {
    return "Unknown";
  }

  const elapsed = now - then;
  if (elapsed < 0) {
    return "Scheduled";
  }
  if (elapsed < MINUTE) {
    return "Just now";
  }
  if (elapsed < HOUR) {
    return `${Math.floor(elapsed / MINUTE)} min ago`;
  }
  if (elapsed < DAY) {
    return `${Math.floor(elapsed / HOUR)} h ago`;
  }
  return `${Math.floor(elapsed / DAY)} d ago`;
}
