import type { CasePublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { FlashNotice } from "@/components/flash-notice";
import { LateBadge } from "@/components/safety/actions";
import { NeedsMe } from "@/components/safety/my-work";
import {
  LINK,
  QUIET_LINK,
  RefusedNotice,
  SelectField,
} from "@/components/safety/parts";
import { BandBadge } from "@/components/safety/risk-table";
import { Shell } from "@/components/shell";
import { hasRequests } from "@/lib/menu";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import type { IssueList, ListFilter } from "@/lib/safety/load";
import { loadIssues } from "@/lib/safety/load";
import type { Programme } from "@/lib/safety/programmes";
import {
  BANDS,
  day,
  lateWords,
  STEPS,
  stepName,
  when,
} from "@/lib/safety/words";
import { LEVELS } from "@/lib/safety/work";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Safety" };

type Query = Record<string, string | string[] | undefined>;

function parseFilter(query: Query): ListFilter {
  const one = (name: string) => {
    const value = query[name];
    return typeof value === "string" ? value : undefined;
  };
  const page = Number(one("page") ?? 1);
  return {
    level: LEVELS.find((l) => l === one("level")),
    page: Number.isInteger(page) && page > 0 && page < 100_000 ? page : 1,
    programme: one("programme"),
    status: STEPS.find((s) => s.status === one("status"))?.status,
  };
}

function address(base: string, filter: ListFilter, page: number) {
  const query = new URLSearchParams();
  if (filter.programme) query.set("programme", filter.programme);
  if (filter.status) query.set("status", filter.status);
  if (filter.level) query.set("level", filter.level);
  if (page > 1) query.set("page", String(page));
  const text = query.toString();
  return text ? `${base}?${text}` : base;
}

function Filters({
  base,
  filter,
  programme,
  programmes,
}: {
  base: string;
  filter: ListFilter;
  programme: Programme;
  programmes: readonly Programme[];
}) {
  return (
    <form
      action={base}
      aria-label="Filter the issues"
      autoComplete="off"
      className="grid grid-cols-1 items-end gap-3 max-lg:**:data-[slot=native-select]:text-base sm:flex sm:flex-wrap"
      method="get"
    >
      {programmes.length > 1 ? (
        <SelectField
          id="filter-programme"
          label="Programme"
          name="programme"
          options={programmes.map((p) => ({ id: p.path, name: p.name }))}
          value={programme.path}
        />
      ) : null}
      <SelectField
        id="filter-status"
        label="Step"
        name="status"
        options={[
          { id: "", name: "All open issues" },
          ...STEPS.map((s) => ({ id: s.status, name: s.name })),
        ]}
        value={filter.status}
      />
      {filter.status === "closed" ? null : (
        <SelectField
          id="filter-level"
          label="Risk now"
          name="level"
          options={[
            { id: "", name: "Any risk" },
            ...LEVELS.map((l) => ({
              id: l,
              name: l === "none" ? "Not assessed" : BANDS[l].name,
            })),
          ]}
          value={filter.level}
        />
      )}
      <Button className="h-11" type="submit" variant="outline">
        Show
      </Button>
    </form>
  );
}

function IssueRow({
  base,
  children,
  issue,
}: {
  base: string;
  children?: React.ReactNode;
  issue: CasePublic;
}) {
  return (
    <li className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-3 xl:grid-cols-[minmax(0,1fr)_10rem_10rem_11rem] xl:items-start">
      <div className="min-w-0 sm:col-span-3 xl:col-span-1">
        <a
          className={`${LINK} wrap-anywhere max-lg:min-h-11 max-lg:content-center`}
          href={`${base}/${encodeURIComponent(issue.id)}`}
        >
          {issue.title}
        </a>
        <p className="text-muted-foreground text-sm wrap-anywhere">
          {issue.reference}
          {issue.location ? `, ${issue.location}` : ""}
          {issue.closed_at
            ? `, closed ${when(issue.closed_at)}`
            : `, reported ${when(issue.created_at)}`}
        </p>
      </div>
      {children}
    </li>
  );
}

/** The dates of its open actions, as FastAPI counted them. */
function Deadline({ issue }: { issue: CasePublic }) {
  const late = issue.overdue_actions ?? 0;
  const next = issue.next_due_date;
  if (late > 0) {
    return (
      <>
        <LateBadge>{lateWords(late)}</LateBadge>
        {next ? (
          <span className="block pt-0.5">
            {late > 1 ? "First due" : "Due"} {day(next)}
          </span>
        ) : null}
      </>
    );
  }
  return next ? `Next due ${day(next)}` : "None open";
}

function OpenRow({ base, issue }: { base: string; issue: CasePublic }) {
  const risk = issue.current_risk;
  return (
    <IssueRow base={base} issue={issue}>
      <p className="text-sm">
        <span className="text-muted-foreground xl:sr-only">Step: </span>
        {stepName(issue.status)}
        {issue.investigation_status === "submitted" ? (
          <span className="block">Waits for approval</span>
        ) : null}
      </p>
      <p className="text-sm">
        <span className="text-muted-foreground xl:sr-only">Risk: </span>
        {risk ? (
          <span className="inline-flex items-center gap-1.5 align-middle">
            <BandBadge band={risk.band} />
            <span className="tabular-nums">{risk.index}</span>
          </span>
        ) : (
          "Not assessed"
        )}
      </p>
      <div className="text-sm">
        <span className="text-muted-foreground xl:sr-only">Actions: </span>
        <Deadline issue={issue} />
      </div>
    </IssueRow>
  );
}

function Pages({
  base,
  filter,
  last,
}: {
  base: string;
  filter: ListFilter;
  last: number;
}) {
  if (last <= 1) return null;
  const { page } = filter;
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center gap-3">
      {page > 1 ? (
        <a className={QUIET_LINK} href={address(base, filter, page - 1)}>
          Previous page
        </a>
      ) : null}
      <span className="text-sm">
        Page {page} of {last}
      </span>
      {page < last ? (
        <a className={QUIET_LINK} href={address(base, filter, page + 1)}>
          Next page
        </a>
      ) : null}
    </nav>
  );
}

function NoIssues({
  base,
  filter,
  mayReport,
}: {
  base: string;
  filter: ListFilter;
  mayReport: boolean;
}) {
  if (filter.status === "closed")
    return <p className="text-sm">No closed issues here.</p>;
  if (filter.level || filter.status) {
    return (
      <div className="space-y-2 text-sm">
        <p>No open issue matches.</p>
        <a
          className={QUIET_LINK}
          href={address(base, { page: 1, programme: filter.programme }, 1)}
        >
          Show all open issues
        </a>
      </div>
    );
  }
  return (
    <p className="text-sm">
      No open safety issues.
      {mayReport
        ? " If you saw something unsafe, report it: also when nothing happened."
        : ""}
    </p>
  );
}

function heading(filter: ListFilter) {
  if (filter.status === "closed") return "Closed issues";
  return filter.level || filter.status ? "Issues found" : "Open issues";
}

function Issues({
  base,
  filter,
  result,
}: {
  base: string;
  filter: ListFilter;
  result: IssueList;
}) {
  const { list, programme, programmes, rights } = result;
  const closed = filter.status === "closed";
  const at = `${base}/${programme.path}`;
  return (
    <section aria-labelledby="issues" className="space-y-4">
      <h2 className="text-lg font-semibold" id="issues">
        {heading(filter)} ({list.count})
      </h2>
      <Filters
        base={base}
        filter={filter}
        programme={programme}
        programmes={programmes}
      />
      {list.data.length ? (
        <>
          <p className="text-muted-foreground text-sm">
            {closed
              ? "The newest come first."
              : "Issues with a late action come first, then the highest risk, then the oldest."}
          </p>
          <ul
            aria-label="Issues"
            className="divide-border border-border divide-y border-y"
          >
            {list.data.map((issue) =>
              closed ? (
                <IssueRow base={at} issue={issue} key={issue.id}>
                  <p className="text-sm sm:col-span-3">
                    {issue.closed_no_risk ? "No risk found" : "Closed"}
                  </p>
                </IssueRow>
              ) : (
                <OpenRow base={at} issue={issue} key={issue.id} />
              )
            )}
          </ul>
        </>
      ) : (
        <NoIssues base={base} filter={filter} mayReport={rights.write} />
      )}
      <Pages
        base={base}
        filter={{ ...filter, page: list.page }}
        last={list.total_pages}
      />
    </section>
  );
}

export default async function SafetyPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<Query>;
}) {
  const { org } = await params;
  const filter = parseFilter(await searchParams);
  const here = `/${org}/safety`;
  const notice = noticeFromFlash(flashOn(await cookies(), here));
  const session = await requireSession(here);
  const requestsRead = hasRequests(session.accessToken, org);
  const result = await loadIssues(session.accessToken, org, filter);
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const requests = await requestsRead;
  const base = `/${encodeURIComponent(org)}/safety`;

  if (result.kind !== "ok") {
    return (
      <Shell
        account={session.userId}
        email={session.email}
        menu={{ requests, safety: result.kind === "unavailable" }}
        name={session.name}
        org={org}
        title="Safety"
      >
        <FlashNotice notice={notice} />
        <RefusedNotice kind={result.kind} />
      </Shell>
    );
  }

  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={{ requests, safety: true }}
      name={session.name}
      org={org}
      title={`${result.organisationName}, safety`}
    >
      <FlashNotice notice={notice} />
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{result.programme.name}</h1>
        {result.rights.write ? (
          <Button
            className="h-11"
            nativeButton={false}
            render={<a href={`${base}/new`}>Report an issue</a>}
          />
        ) : null}
      </header>
      {filter.status === "closed" ? null : (
        <NeedsMe base={`${base}/${result.programme.path}`} work={result.work} />
      )}
      <Issues base={base} filter={filter} result={result} />
    </Shell>
  );
}
