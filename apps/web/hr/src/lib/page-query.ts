import type { Route } from "next";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SEGMENT = /^[\w-]+$/u;
const MAX_PAGE = 10_000;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** Whether an id can stand in an address as one part of it; many ids are words. */
export function isPathSegment(value: string): boolean {
  return SEGMENT.test(value);
}

/** One value of the address: a repeated one (`?a=1&a=2`) arrives as a list. */
export type QueryValue = string | string[] | undefined;

/** The first value, so that a repeated one never breaks a page. */
export function first(raw: QueryValue): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

/** The page number in the address, or 1 for anything that is not one. */
export function pickPage(raw: QueryValue): number {
  const page = Number(first(raw));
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
