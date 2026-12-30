import {
  authGetEffectiveAccessQueryKey,
  authStepUpSessionMutationKey,
  hrGetHrProfileMeQueryKey,
  janitorialGetAccessQueryKey,
  janitorialSpecQueryKey,
  storesGetAccessQueryKey,
  transportGetAccessQueryKey,
} from "@barrelsgd/api-client";

const urlOf = ([{ url }]: readonly [{ url: string }, ...unknown[]]) => url;
const moduleOf = (url: string) => url.slice(0, url.lastIndexOf("/") + 1);

/** The services: FastAPI asks for the person's own right on each of their routes. */
const MODULES = [
  moduleOf(urlOf(transportGetAccessQueryKey())),
  moduleOf(urlOf(janitorialGetAccessQueryKey())),
  moduleOf(urlOf(storesGetAccessQueryKey())),
];

/** The whole cleaning specification: no page here reads it, so nobody gets it from here. */
const NOT_PASSED_ON = urlOf(janitorialSpecQueryKey());

/** What the pages of the services ask besides, each with its one method. */
const SINGLE_CALLS: Readonly<Record<string, string>> = {
  [urlOf(authGetEffectiveAccessQueryKey())]: "GET",
  [urlOf(authStepUpSessionMutationKey())]: "POST",
  // The department on a new requisition.
  [urlOf(hrGetHrProfileMeQueryKey())]: "GET",
};

const API_PREFIX = "/api/v1/";
const SEGMENT = /^[A-Za-z0-9._~-]+$/u;

/** The browser's path as plain segments, or null for anything that is not one. */
function plainPath(pathname: string): string | null {
  if (!pathname.startsWith(API_PREFIX)) return null;
  const segments: string[] = [];
  for (const raw of pathname.slice(API_PREFIX.length).split("/")) {
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (segment === "." || segment === ".." || !SEGMENT.test(segment)) {
      return null;
    }
    segments.push(segment);
  }
  return `${API_PREFIX}${segments.join("/")}`;
}

/**
 * The FastAPI address for a call of a service page, or null when this app does not pass
 * it on. The browser's path is never used as an address: it is checked piece by piece,
 * must be one of the services, and is put behind the fixed base.
 */
export function serviceApiUrl(
  method: string,
  { pathname, search }: Pick<URL, "pathname" | "search">,
  { apiPrefix, baseUrl }: { apiPrefix: string; baseUrl: string }
): URL | null {
  const path = plainPath(pathname);
  if (!path || path === NOT_PASSED_ON) return null;
  const allowed =
    MODULES.some((prefix) => path.startsWith(prefix)) ||
    SINGLE_CALLS[path] === method;
  if (!allowed) return null;
  const url = new URL(baseUrl);
  url.pathname = `${apiPrefix}/${path.slice(API_PREFIX.length)}`;
  url.search = search;
  return url;
}
