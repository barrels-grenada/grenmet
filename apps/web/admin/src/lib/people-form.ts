// Query parsing for the People list (ADR-0070 section 6). The API filters and pages in
// SQL; this only turns the URL into the query it accepts, so a bad value falls back to
// the default instead of reaching the API.

export const PEOPLE_PAGE_SIZE = 25;
const PEOPLE_SEARCH_MAX = 100;
const PERSON_STATUSES = ["active", "inactive", "pending"] as const;
type PersonStatusFilter = (typeof PERSON_STATUSES)[number];

export interface PeopleQuery {
  page: number;
  search: string | undefined;
  status: PersonStatusFilter | undefined;
}

function isPersonStatus(value: string): value is PersonStatusFilter {
  return (PERSON_STATUSES as readonly string[]).includes(value);
}

export function parsePeopleQuery(raw: {
  page?: string;
  q?: string;
  status?: string;
}): PeopleQuery {
  const page = Number.parseInt(raw.page ?? "1", 10);
  const search = (raw.q ?? "").trim().slice(0, PEOPLE_SEARCH_MAX);
  const status = raw.status ?? "";
  return {
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    search: search.length > 0 ? search : undefined,
    status: isPersonStatus(status) ? status : undefined,
  };
}

/** The list URL for another page, keeping the same search and status. */
export function peopleHref(query: PeopleQuery, page: number): string {
  const params = new URLSearchParams();
  if (query.search) params.set("q", query.search);
  if (query.status) params.set("status", query.status);
  if (page > 1) params.set("page", String(page));
  const text = params.toString();
  return text ? `/people?${text}` : "/people";
}
