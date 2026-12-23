/**
 * Opening and closing of tenders and notices. Times are local time in Grenada,
 * which is UTC-4 all year. The site is static, so "open" and "closed" are
 * worked out in the reader's browser (`NoticeStatus`), never at build time.
 */

export interface NoticeDates {
  readonly closes?: string | undefined;
  readonly closesTime?: string | undefined;
  readonly opens: string;
}

export type NoticeState = "upcoming" | "open" | "closed";

const GRENADA_OFFSET = "-04:00";
const DAY_MS = 86_400_000;

const startOfDay = (date: string) =>
  Date.parse(`${date}T00:00:00${GRENADA_OFFSET}`);

/** The first moment the notice is closed, or null when it has no closing date. */
export function closingMoment(notice: NoticeDates): number | null {
  if (!notice.closes) {
    return null;
  }
  return notice.closesTime
    ? Date.parse(`${notice.closes}T${notice.closesTime}:00${GRENADA_OFFSET}`)
    : startOfDay(notice.closes) + DAY_MS;
}

export function noticeState(notice: NoticeDates, now: number): NoticeState {
  if (now < startOfDay(notice.opens)) {
    return "upcoming";
  }
  const closing = closingMoment(notice);
  return closing !== null && now >= closing ? "closed" : "open";
}

/** Newest opening date first; the same day in title order. */
export function newestNoticesFirst<
  T extends NoticeDates & { readonly title: string },
>(notices: readonly T[]): T[] {
  return [...notices].sort(
    (a, b) => b.opens.localeCompare(a.opens) || a.title.localeCompare(b.title)
  );
}
