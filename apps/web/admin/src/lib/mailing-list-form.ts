// Query parsing for the mailing list pages (#2646). The API filters and pages in SQL;
// this only turns the URL into the query it accepts, so a bad value falls back to the
// default instead of reaching the API.

export const SUBSCRIBER_PAGE_SIZE = 50;
const SUBSCRIBER_STATUSES = ["pending", "confirmed", "unsubscribed"] as const;
export type SubscriberStatusFilter = (typeof SUBSCRIBER_STATUSES)[number];

const LIST_KEY = /^[a-z0-9-]{1,40}$/u;

export interface SubscriberQuery {
  page: number;
  status: SubscriberStatusFilter | undefined;
}

function isSubscriberStatus(value: string): value is SubscriberStatusFilter {
  return (SUBSCRIBER_STATUSES as readonly string[]).includes(value);
}

/** A list key from the address, or undefined when it cannot be one. */
export function parseListKey(raw: string): string | undefined {
  return LIST_KEY.test(raw) ? raw : undefined;
}

export function parseSubscriberQuery(raw: {
  page?: string;
  status?: string;
}): SubscriberQuery {
  const page = Number.parseInt(raw.page ?? "1", 10);
  const status = raw.status ?? "";
  return {
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    status: isSubscriberStatus(status) ? status : undefined,
  };
}

/** The list URL for another page, keeping the same status filter. */
export function subscribersHref(
  listKey: string,
  query: SubscriberQuery,
  page: number
): string {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (page > 1) params.set("page", String(page));
  const text = params.toString();
  const base = `/mailing-lists/${encodeURIComponent(listKey)}`;
  return text ? `${base}?${text}` : base;
}
