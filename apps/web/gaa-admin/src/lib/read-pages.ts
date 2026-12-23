/**
 * Read every page of a numbered list: page 1 first, then the rest, a few at a
 * time. One place for it (#4757), so no screen stops at the first page.
 */

export const PAGE_SIZE = 100;
/** 10,000 rows: far past any staff list, and a stop if a count is wrong. */
export const MAX_PAGES = 100;
const PARALLEL = 4;
/** A short interruption is over by then; two attempts at once would meet the same one. */
const RETRY_PAUSE_MS = 500;

/** Why a result may not hold the whole list. */
export type PageGap = "capped" | "changed" | "failed";

export interface Pages<T> {
  gap: PageGap | null;
  items: T[];
  total: number;
}

type ReadPage<T> = (
  page: number,
  size: number
) => Promise<{ count: number; data: T[] }>;

/** A refusal is about the whole list, never just one page of it. */
function isRefusal(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 401 || status === 403;
}

async function readWithRetry<T>(
  readPage: ReadPage<T>,
  page: number,
  isRefused?: () => boolean
) {
  try {
    return await readPage(page, PAGE_SIZE);
  } catch (error) {
    if (isRefusal(error)) throw error;
    if (error instanceof Error && error.name === "AbortError") throw error;
    await new Promise((resolve) => {
      setTimeout(resolve, RETRY_PAUSE_MS);
    });
    // Another page was refused meanwhile: that answer is about this one too.
    if (isRefused?.()) throw error;
    return readPage(page, PAGE_SIZE);
  }
}

/**
 * Page 1 failing twice, or any refusal, throws. A later page failing twice
 * leaves the rest of the list with `gap: "failed"` for the screen to explain.
 */
export async function readPages<T extends { id: string }>(
  readPage: ReadPage<T>
): Promise<Pages<T>> {
  const first = await readWithRetry(readPage, 1);
  const wanted = Math.ceil(first.count / PAGE_SIZE);
  const last = Math.min(wanted, MAX_PAGES);
  const pages: T[][] = [first.data];
  let total = first.count;
  let changed = false;
  let failed = false;
  let refused = false;
  const isRefused = () => refused;
  let next = 2;
  async function worker(): Promise<void> {
    while (next <= last && !failed) {
      const page = next;
      next += 1;
      try {
        const result = await readWithRetry(readPage, page, isRefused);
        pages[page - 1] = result.data;
        if (result.count !== first.count) changed = true;
        total = Math.max(total, result.count);
      } catch (error) {
        failed = true;
        if (isRefusal(error)) {
          refused = true;
          throw error;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  // Someone added or removed between two reads shifts the rows: keep each once.
  const byId = new Map<string, T>();
  for (const item of pages.flat()) byId.set(item.id, item);
  const items = [...byId.values()];
  let gap: PageGap | null = null;
  if (failed) gap = "failed";
  else if (wanted > MAX_PAGES) gap = "capped";
  else if (changed || items.length < total) gap = "changed";
  return { gap, items, total };
}

/** The whole list or an error, for screens that must not work on part of it. */
export async function readAllPages<T extends { id: string }>(
  readPage: ReadPage<T>
): Promise<T[]> {
  const { gap, items } = await readPages(readPage);
  if (gap) throw new Error(`The list is incomplete (${gap}).`);
  return items;
}
