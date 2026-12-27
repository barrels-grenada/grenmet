/**
 * Opening and closing of tenders, notices and positions. Times are local time in Grenada,
 * which is UTC-4 all year. The site is static, so "open" and "closed" are
 * worked out in the reader's browser (`NoticeStatus`, `PositionList`), never at
 * build time.
 */

export interface NoticeDates {
  readonly closes?: string | undefined;
  readonly closesTime?: string | undefined;
  /** Without it the notice is open from the start. */
  readonly opens?: string | undefined;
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
  if (notice.opens && now < startOfDay(notice.opens)) {
    return "upcoming";
  }
  const closing = closingMoment(notice);
  return closing !== null && now >= closing ? "closed" : "open";
}

/** Newest opening date first; the same day in title order. */
export function newestNoticesFirst<
  T extends { readonly opens: string; readonly title: string },
>(notices: readonly T[]): T[] {
  return [...notices].sort(
    (a, b) => b.opens.localeCompare(a.opens) || a.title.localeCompare(b.title)
  );
}

/** The next moment the state changes, or null when it never changes again. */
export function nextChange(notice: NoticeDates, now: number): number | null {
  const opening = notice.opens ? startOfDay(notice.opens) : null;
  if (opening !== null && now < opening) {
    return opening;
  }
  const closing = closingMoment(notice);
  return closing !== null && now < closing ? closing : null;
}

/** The longest wait a browser timer can hold, about 24 days. */
const LONGEST_WAIT_MS = 2_147_483_647;

/**
 * Calls `onChange` at the moment a notice opens or closes, and when the reader
 * comes back to the page: a browser holds timers back in a hidden tab and stops
 * them while the device sleeps. Returns the function that stops watching.
 */
export function watchNotice(
  notice: NoticeDates,
  onChange: () => void
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    clearTimeout(timer);
    onChange();
    schedule();
  };
  const schedule = () => {
    const now = Date.now();
    const next = nextChange(notice, now);
    if (next !== null) {
      timer = setTimeout(check, Math.min(next - now, LONGEST_WAIT_MS));
    }
  };
  schedule();
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("pageshow", check);
  };
}
