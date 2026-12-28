import type {
  RequestKind,
  RequestState,
  SenderRequestSummary,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { when } from "@/lib/report-format";
import type { InboxFilters } from "@/lib/requests/load";
import { loadInbox, REQUESTS_ON_PAGE } from "@/lib/requests/load";
import { KINDS, STATES } from "@/lib/requests/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Requests" };

const PAGE_NUMBER = /^[1-9]\d{0,3}$/u;

interface Asked {
  kind?: string;
  mine?: string;
  page?: string;
  state?: string;
}

/** What the address asks for; anything unknown is as if it was not there. */
function filtersOf({ kind, mine, page, state }: Asked): InboxFilters {
  return {
    state:
      state && Object.hasOwn(STATES, state) ? (state as RequestState) : "new",
    kind:
      kind && Object.hasOwn(KINDS, kind) ? (kind as RequestKind) : undefined,
    mine: mine === "1",
    page: page && PAGE_NUMBER.test(page) ? Number(page) : 1,
  };
}

function address(filters: InboxFilters, change: Partial<InboxFilters>): string {
  const { kind, mine, page, state } = { ...filters, page: 1, ...change };
  const query = new URLSearchParams({ state });
  if (kind) query.set("kind", kind);
  if (mine) query.set("mine", "1");
  if (page > 1) query.set("page", String(page));
  return `?${query}`;
}

function Filters({ filters }: { filters: InboxFilters }) {
  return (
    <div className="space-y-4">
      <nav aria-label="Requests by state" className="flex flex-wrap gap-2">
        {(Object.keys(STATES) as RequestState[]).map((state) => (
          <a
            aria-current={state === filters.state ? "page" : undefined}
            className={
              state === filters.state
                ? `${LINK} bg-primary text-primary-foreground hover:bg-primary`
                : LINK
            }
            href={address(filters, { state })}
            key={state}
          >
            {STATES[state]}
          </a>
        ))}
      </nav>
      <form className="flex flex-wrap items-end gap-4" method="get">
        <input name="state" type="hidden" value={filters.state} />
        <label className="block">
          Kind of request
          <select
            className={FIELD}
            defaultValue={filters.kind ?? ""}
            name="kind"
          >
            <option value="">Every kind</option>
            {Object.entries(KINDS).map(([kind, words]) => (
              <option key={kind} value={kind}>
                {words}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-flex min-h-12 items-center gap-2">
          <input
            className="size-5"
            defaultChecked={filters.mine}
            name="mine"
            type="checkbox"
            value="1"
          />
          Only what is assigned to me
        </label>
        <button className={LINK} type="submit">
          Show
        </button>
      </form>
    </div>
  );
}

function Row({
  base,
  request,
}: {
  base: string;
  request: SenderRequestSummary;
}) {
  const holder = request.assignee_user_id
    ? (request.assignee_name ?? "a colleague without a name")
    : null;
  return (
    <li>
      <a
        className="hover:bg-muted flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-1 px-2 py-3"
        href={`${base}/requests/${encodeURIComponent(request.id)}`}
      >
        <span className="min-w-0">
          <span className="block font-semibold">{KINDS[request.kind]}</span>
          <span className="text-muted-foreground text-sm break-words">
            {request.reference}
            {request.sender_name ? `, ${request.sender_name}` : ""}
            {request.airport ? `, ${request.airport}` : ""}
          </span>
        </span>
        <span className="text-sm">
          <span className="block">Received {when(request.created_at)}</span>
          <span className={holder || request.team ? "" : "font-semibold"}>
            {[holder, request.team].filter(Boolean).join(", ") ||
              "Nobody has it yet"}
          </span>
        </span>
      </a>
    </li>
  );
}

function InboxLinks({
  base,
  items,
  settings,
}: {
  base: string;
  items: boolean;
  settings: boolean;
}) {
  if (!(items || settings)) return null;
  return (
    <p className="mt-3 flex flex-wrap gap-2">
      {items ? (
        <a className={LINK} href={`${base}/requests/found-items`}>
          Found items
        </a>
      ) : null}
      {settings ? (
        <a className={LINK} href={`${base}/requests/settings`}>
          Settings
        </a>
      ) : null}
    </p>
  );
}

export default async function RequestsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<Asked>;
}) {
  const { org } = await params;
  const filters = filtersOf(await searchParams);
  const base = `/${encodeURIComponent(org)}`;
  return (
    <ReportFrame
      load={(token) => loadInbox(token, org, filters)}
      module="public requests"
      org={org}
      path={`/${org}/requests`}
      title="requests"
      what="The requests"
    >
      {({ canOpenItems, canOpenSettings, count, data }) => (
        <>
          <header>
            <h1 className="text-2xl font-semibold">Requests</h1>
            <p className="text-muted-foreground">
              What the public sent with the forms on the website, newest first.
              Times are Grenada time.
            </p>
            <InboxLinks
              base={base}
              items={canOpenItems}
              settings={canOpenSettings}
            />
          </header>
          <Filters filters={filters} />
          {data.length === 0 ? (
            <p className="text-muted-foreground">
              {filters.page > 1
                ? "No more requests here."
                : `No request here is "${STATES[filters.state]}"${filters.kind || filters.mine ? " with this filter" : ""}.`}
            </p>
          ) : (
            <>
              <p>
                {count} {count === 1 ? "request" : "requests"}
              </p>
              <ul className="divide-y border-y">
                {data.map((request) => (
                  <Row base={base} key={request.id} request={request} />
                ))}
              </ul>
            </>
          )}
          <nav aria-label="More requests" className="flex gap-2">
            {filters.page > 1 ? (
              <a
                className={LINK}
                href={address(filters, { page: filters.page - 1 })}
              >
                Newer
              </a>
            ) : null}
            {count > filters.page * REQUESTS_ON_PAGE ? (
              <a
                className={LINK}
                href={address(filters, { page: filters.page + 1 })}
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
