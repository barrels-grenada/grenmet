import type { SearchEntry } from "@/lib/account-sections";
import { SEARCH_INDEX } from "@/lib/account-sections";

const WORD_BREAKS = /\s+/u;

/** Entries whose title or keywords contain every word typed (case-insensitive). */
export function searchAccount(
  query: string,
  index: readonly SearchEntry[] = SEARCH_INDEX
): readonly SearchEntry[] {
  const words = query.toLowerCase().split(WORD_BREAKS).filter(Boolean);
  if (words.length === 0) {
    return [];
  }
  return index.filter((entry) => {
    const haystack = `${entry.title} ${entry.keywords}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
