import type { Route } from "next";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_PAGE = 10_000;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** The page number in the address, or 1 for anything that is not one. */
export function pickPage(raw: string | undefined): number {
  const page = Number(raw);
  return Number.isInteger(page) && page >= 1 && page <= MAX_PAGE ? page : 1;
}

/** `path` with the filters that are set. */
export function hrefWith(
  path: string,
  params: Record<string, string | undefined>
): Route {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) {
      query.set(key, value);
    }
  }
  const text = query.toString();
  return (text ? `${path}?${text}` : path) as Route;
}
