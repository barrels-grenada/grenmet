import type { Where } from "payload";
import { NOTE_KIND } from "./duty-note";
import { grenadaToday } from "./grenada-day";
import { isLive, PUBLISHED } from "./publication-status";

/**
 * When a published item is on the public site. An editor can set a time to
 * show it from (`publishAt`) and a time to take it off (`unpublishAt`); with
 * neither set it shows as soon as it is published. Times are checked when a
 * reader asks, so no background job has to run.
 */
export interface PublicationWindow {
  publishAt?: unknown;
  status?: unknown;
  unpublishAt?: unknown;
}

const time = (value: unknown): number | null => {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? null : parsed;
};

/**
 * True when a published document is inside its show-from / take-off window: `publicWhere`
 * for something already read, which has no dates of its own (a story, a question, a card
 * picture).
 */
export function isOnSite(
  doc: PublicationWindow,
  now: Date = new Date()
): boolean {
  if (!isLive(doc)) return false;
  const at = now.getTime();
  const from = time(doc.publishAt);
  const until = time(doc.unpublishAt);
  return (from === null || from <= at) && (until === null || until > at);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The end some posts have of their own, on top of the take-off time. */
const OWN_DATES: Record<string, (now: Date) => Where> = {
  // A live post leaves at its expiry. The duty note always has one: without it, it never shows.
  "live-posts": (now) => {
    const unexpired: Where = { expiresAt: { greater_than: now.toISOString() } };
    const withoutEnd: Where = {
      expiresAt: { exists: false },
      kind: { not_equals: NOTE_KIND },
    };
    return { or: [unexpired, withoutEnd] };
  },
  // A sky note shows from its first to its last day, in Grenada's calendar.
  discover: (now) => {
    const today = new Date(`${grenadaToday(now).iso}T00:00:00.000Z`);
    const tomorrow = new Date(today.getTime() + DAY_MS);
    const anotherType: Where = { type: { not_equals: "sky-note" } };
    const itsDays: Where = {
      startsOn: { less_than: tomorrow.toISOString() },
      endsOn: { greater_than_equal: today.toISOString() },
    };
    return { or: [anotherType, itsDays] };
  },
};

/**
 * The one rule for when a post is public, as a `where` clause: published, inside its
 * window and its own dates, plus the caller's conditions. The public feeds ask with it,
 * and `readPosts` (`access.ts`) holds every signed-out request to it.
 */
export function publicWhere(
  collection: string,
  now: Date,
  ...conditions: Where[]
): Where {
  const at = now.toISOString();
  const own = OWN_DATES[collection]?.(now);
  return {
    and: [
      { status: { equals: PUBLISHED } },
      {
        or: [
          { publishAt: { exists: false } },
          { publishAt: { less_than_equal: at } },
        ],
      },
      {
        or: [
          { unpublishAt: { exists: false } },
          { unpublishAt: { greater_than: at } },
        ],
      },
      ...(own ? [own] : []),
      ...conditions,
    ],
  };
}
