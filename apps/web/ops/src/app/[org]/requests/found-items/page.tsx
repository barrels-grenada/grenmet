import { randomUUID } from "node:crypto";
import type {
  FoundItemPublic,
  FoundItemState,
  PropertyCategory,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { grenadaToday, isDay } from "@/lib/log-day";
import { shortDay } from "@/lib/report-format";
import type { ItemFilters } from "@/lib/requests/found";
import { ITEMS_ON_PAGE, loadItems } from "@/lib/requests/found";
import { CATEGORIES, ITEM_STATES } from "@/lib/requests/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Found items" };

const PAGE_NUMBER = /^[1-9]\d{0,3}$/u;
const REQUEST_ID = /^req_[0-9a-f]{16}$/u;

interface Asked {
  category?: string;
  from?: string;
  page?: string;
  request?: string;
  state?: string;
}

/** What the address asks for; anything unknown is as if it was not there. */
function filtersOf({ category, from, page, state }: Asked): ItemFilters {
  return {
    category:
      category && Object.hasOwn(CATEGORIES, category)
        ? (category as PropertyCategory)
        : undefined,
    from: from && isDay(from) ? from : undefined,
    page: page && PAGE_NUMBER.test(page) ? Number(page) : 1,
    state:
      state && Object.hasOwn(ITEM_STATES, state)
        ? (state as FoundItemState)
        : "stored",
  };
}

function address(filters: ItemFilters, page: number, request?: string) {
  const { category, from, state } = filters;
  const query = new URLSearchParams({ state });
  if (category) query.set("category", category);
  if (from) query.set("from", from);
  if (request) query.set("request", request);
  if (page > 1) query.set("page", String(page));
  return `?${query}`;
}

function Choices({ words }: { words: Record<string, string> }) {
  return Object.entries(words).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));
}

function Filters({
  filters,
  request,
}: {
  filters: ItemFilters;
  request?: string;
}) {
  return (
    <form
      autoComplete="off"
      className="flex flex-wrap items-end gap-4"
      method="get"
    >
      {request ? <input name="request" type="hidden" value={request} /> : null}
      <label className="block">
        State
        <select className={FIELD} defaultValue={filters.state} name="state">
          <Choices words={ITEM_STATES} />
        </select>
      </label>
      <label className="block">
        Kind of item
        <select
          className={FIELD}
          defaultValue={filters.category ?? ""}
          name="category"
        >
          <option value="">Every kind</option>
          <Choices words={CATEGORIES} />
        </select>
      </label>
      <label className="block">
        Found on or after
        <input
          className={FIELD}
          defaultValue={filters.from ?? ""}
          name="from"
          type="date"
        />
      </label>
      <button className={LINK} type="submit">
        Show
      </button>
    </form>
  );
}

function NewItemForm({
  airports,
  api,
}: {
  /** Null when they could not be read. */
  airports: string[] | null;
  api: string;
}) {
  const today = grenadaToday();
  return (
    <details>
      <summary className="hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4">
        Record a found item
      </summary>
      <KeptForm
        action={api}
        className="mt-3 max-w-2xl space-y-4"
        comesBack
        once={randomUUID()}
      >
        <input
          name="opened_at"
          type="hidden"
          value={new Date().toISOString()}
        />
        <label className="block">
          Kind of item
          <select className={FIELD} defaultValue="" name="category" required>
            <option value="">Choose…</option>
            <Choices words={CATEGORIES} />
          </select>
        </label>
        <label className="block">
          Description
          <span className="text-muted-foreground block text-sm">
            Colour, size and marks. Never a name or the number of a document.
          </span>
          <textarea
            className={FIELD}
            maxLength={500}
            name="description"
            required
            rows={3}
          />
        </label>
        <label className="block">
          Day it was found
          <span className="text-muted-foreground block text-sm">
            Filled with today. Change it if it was found earlier.
          </span>
          <input
            className={FIELD}
            data-draft-start=""
            defaultValue={today}
            max={today}
            name="found_on"
            required
            type="date"
          />
        </label>
        <label className="block">
          Where it was found
          <input
            className={FIELD}
            maxLength={200}
            name="place_found"
            required
          />
        </label>
        {airports ? null : (
          <p>
            The list of airports could not be read. Read the page again to
            choose one; without it the item is recorded with no airport.
          </p>
        )}
        {airports && airports.length > 0 ? (
          <label className="block">
            Airport
            <select
              className={FIELD}
              data-draft-start=""
              defaultValue={airports.length === 1 ? airports[0] : ""}
              name="airport"
              required
            >
              <option value="">Choose…</option>
              {airports.map((airport) => (
                <option key={airport} value={airport}>
                  {airport}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block">
          Where it is kept
          <input
            className={FIELD}
            maxLength={120}
            name="storage_place"
            required
          />
        </label>
        <button className={BUTTON} type="submit">
          Record the item
        </button>
      </KeptForm>
    </details>
  );
}

function Row({ href, item }: { href: string; item: FoundItemPublic }) {
  return (
    <li>
      <a
        className="hover:bg-muted flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-1 px-2 py-3"
        href={href}
      >
        <span className="min-w-0">
          <span className="block font-semibold">
            {CATEGORIES[item.category]}, {item.reference}
          </span>
          <span className="text-muted-foreground text-sm break-words">
            {item.description ?? "Description removed"}
          </span>
        </span>
        <span className="text-sm">
          Found {shortDay(item.found_on)}, {item.place_found}
        </span>
      </a>
    </li>
  );
}

export default async function FoundItemsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<Asked>;
}) {
  const { org } = await params;
  const asked = await searchParams;
  const filters = filtersOf(asked);
  const request = REQUEST_ID.test(asked.request ?? "")
    ? asked.request
    : undefined;
  const base = `/${encodeURIComponent(org)}/requests`;
  return (
    <ReportFrame
      load={(token) => loadItems(token, org, filters)}
      org={org}
      part="public requests"
      path={`/${org}/requests/found-items`}
      title="found items"
      what="The found items"
    >
      {({ airports, items }) => (
        <>
          <a
            className={LINK}
            href={request ? `${base}/${encodeURIComponent(request)}` : base}
          >
            {request ? "Back to the request" : "All requests"}
          </a>
          <header>
            <h1 className="text-2xl font-semibold">Found items</h1>
            <p className="text-muted-foreground">
              {request
                ? "Open the item that fits the request, then match it there."
                : "What was found at the airport and where it is kept."}
            </p>
          </header>
          {items.can_add ? (
            <NewItemForm
              airports={airports}
              api={`/api/org/${encodeURIComponent(org)}/requests/found-items`}
            />
          ) : null}
          <Filters filters={filters} request={request} />
          {items.data.length === 0 ? (
            <p className="text-muted-foreground">
              No item fits. Try a wider choice.
            </p>
          ) : (
            <ul className="divide-y border-y">
              {items.data.map((item) => (
                <Row
                  href={`${base}/found-items/${encodeURIComponent(item.id)}${request ? `?request=${request}` : ""}`}
                  item={item}
                  key={item.id}
                />
              ))}
            </ul>
          )}
          <nav aria-label="More items" className="flex gap-2">
            {filters.page > 1 ? (
              <a
                className={LINK}
                href={address(filters, filters.page - 1, request)}
              >
                Newer
              </a>
            ) : null}
            {items.count > filters.page * ITEMS_ON_PAGE ? (
              <a
                className={LINK}
                href={address(filters, filters.page + 1, request)}
              >
                Older
              </a>
            ) : null}
          </nav>
        </>
      )}
    </ReportFrame>
  );
}
