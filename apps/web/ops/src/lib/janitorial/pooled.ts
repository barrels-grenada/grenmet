/**
 * Runs `work` for every item, at most `size` at a time, and keeps the order.
 * For reads the API offers per area or per building only. One failure fails the
 * whole read, so a page never shows a part as if it were everything.
 */
export async function pooled<T, R>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    const index = next;
    next += 1;
    const item = items[index];
    if (item === undefined) return;
    results[index] = await work(item);
    return worker();
  }
  await Promise.all(Array.from({ length: size }, worker));
  return results;
}
