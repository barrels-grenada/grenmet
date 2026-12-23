import type { CasePublic, CaseStatus } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { FlashNotice } from "@/components/flash-notice";
import { ActionState } from "@/components/safety/actions";
import { NeedsMe } from "@/components/safety/my-work";
import {
  LINK,
  QUIET_LINK,
  RefusedNotice,
  SelectField,
} from "@/components/safety/parts";
import { BandBadge } from "@/components/safety/risk-table";
import { Shell } from "@/components/shell";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import type { SafetyOverview } from "@/lib/safety/load";
import { loadClosed, loadSafety, PAGE_SIZE } from "@/lib/safety/load";
import type { Programme } from "@/lib/safety/programmes";
import {
  BANDS,
  currentRisk,
  grenadaToday,
  STEPS,
  stepName,
  when,
} from "@/lib/safety/words";
import type { Level, OpenIssue } from "@/lib/safety/work";
import {
  isLate,
  LEVELS,
  matches,
  mostUrgentFirst,
  myWork,
} from "@/lib/safety/work";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Safety" };

interface Filter {
  level?: Level;
  page: number;
  programme?: string;
  status?: CaseStatus;
}

type Query = Record<string, string | string[] | undefined>;

function parseFilter(query: Query): Filter {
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

function address(base: string, filter: Filter, page: number) {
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
  filter: Filter;
  programme: Programme;
  programmes: readonly Programme[];
}) {
  return (
    <form
      action={base}
      aria-label="Filter the issues"
      className="grid grid-cols-1 items-end gap-3 sm:flex sm:flex-wrap"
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
    <li className="grid gap-x-6 gap-y-2 py-4 md:grid-cols-[minmax(0,1fr)_10rem_9rem_11rem] md:items-start">
      <div className="min-w-0">
        <a
          className={`${LINK} wrap-anywhere`}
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

function OpenRow({
  base,
  item,
  today,
}: {
  base: string;
  item: OpenIssue;
  today: string;
}) {
  const { detail, issue } = item;
  const risk = detail && currentRisk(detail);
  const open = detail?.actions.filter((a) => a.status === "open") ?? [];
  const next = open[0];
  const late = open.filter((a) => isLate(a, today)).length;
  const noneOpen = detail?.actions.some((a) => a.status === "done")
    ? "Waiting to be checked"
    : "None open";
  return (
    <IssueRow base={base} issue={issue}>
      <p className="text-sm">
        <span className="text-muted-foreground md:sr-only">Step: </span>
        {stepName(issue.status)}
      </p>
      {detail ? (
        <>
          <p className="text-sm">
            <span className="text-muted-foreground md:sr-only">Risk: </span>
            {risk ? <BandBadge band={risk.band} /> : "Not assessed"}
          </p>
          <p className="text-sm">
            <span className="text-muted-foreground md:sr-only">Actions: </span>
            {next ? (
              <>
                <ActionState action={next} today={today} />
                {late > 1 ? ` and ${late - 1} more late` : ""}
              </>
            ) : (
              noneOpen
            )}
          </p>
        </>
      ) : (
        <p className="text-muted-foreground text-sm md:col-span-2">
          Risk and dates not read. Open the issue to see them.
        </p>
      )}
    </IssueRow>
  );
}

function Pages({
  base,
  filter,
  last,
}: {
  base: string;
  filter: Filter;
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

function OpenIssues({
  base,
  filter,
  overview,
}: {
  base: string;
  filter: Filter;
  overview: SafetyOverview;
}) {
  const today = grenadaToday();
  const { beyond, issues, unread } = overview;
  const details = issues.flatMap((i) => (i.detail ? [i.detail] : []));
  const found = mostUrgentFirst(
    issues.filter((i) => matches(i, filter)),
    today
  );
  const last = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const page = Math.min(filter.page, last);
  const at = `${base}/${overview.programme.path}`;
  const unknown = beyond + unread;
  const filtered = Boolean(filter.level || filter.status);
  return (
    <>
      <NeedsMe
        base={at}
        rights={overview.rights}
        today={today}
        work={myWork(details, overview.me)}
      />
      {unknown > 0 ? (
        <p
          className="border-warning max-w-prose border-l-4 pl-3 text-sm"
          role="status"
        >
          The risk and the dates of {unknown} open{" "}
          {unknown === 1 ? "issue" : "issues"} could not be read, so{" "}
          {unknown === 1 ? "it is" : "they are"} not counted under “Needs you
          first” and not found by risk.
        </p>
      ) : null}
      <section aria-labelledby="issues" className="space-y-4">
        <h2 className="text-lg font-semibold" id="issues">
          {filtered ? "Issues found" : "Open issues"} ({found.length})
        </h2>
        <Filters
          base={base}
          filter={filter}
          programme={overview.programme}
          programmes={overview.programmes}
        />
        {found.length ? (
          <>
            <p className="text-muted-foreground text-sm">
              Issues with a late action come first, then the highest risk.
            </p>
            <ul
              aria-label="Issues"
              className="divide-border border-border divide-y border-y"
            >
              {found
                .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
                .map((item) => (
                  <OpenRow
                    base={at}
                    item={item}
                    key={item.issue.id}
                    today={today}
                  />
                ))}
            </ul>
            <Pages base={base} filter={{ ...filter, page }} last={last} />
          </>
        ) : (
          <div className="space-y-2 text-sm">
            <p>
              {filtered
                ? "No open issue matches."
                : "No open safety issues. If you saw something unsafe, report it: also when nothing happened."}
            </p>
            {filtered ? (
              <a
                className={QUIET_LINK}
                href={address(
                  base,
                  { page: 1, programme: filter.programme },
                  1
                )}
              >
                Show all open issues
              </a>
            ) : null}
          </div>
        )}
      </section>
    </>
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
  const closed = filter.status === "closed";
  const result = closed
    ? await loadClosed(session.accessToken, org, filter.programme, filter.page)
    : await loadSafety(session, org, filter.programme);
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}/safety`;

  if (result.kind !== "ok") {
    return (
      <Shell
        email={session.email}
        name={session.name}
        org={org}
        safety={result.kind === "unavailable"}
        title="Safety"
      >
        <FlashNotice notice={notice} />
        <RefusedNotice kind={result.kind} />
      </Shell>
    );
  }

  return (
    <Shell
      email={session.email}
      name={session.name}
      org={org}
      safety
      title={`${result.organisationName}, safety`}
    >
      <FlashNotice notice={notice} />
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{result.programme.name}</h1>
        <Button
          className="h-11"
          nativeButton={false}
          render={<a href={`${base}/new`}>Report an issue</a>}
        />
      </header>
      {"closed" in result ? (
        <section aria-labelledby="issues" className="space-y-4">
          <h2 className="text-lg font-semibold" id="issues">
            Closed issues ({result.closed.count})
          </h2>
          <Filters
            base={base}
            filter={filter}
            programme={result.programme}
            programmes={result.programmes}
          />
          {result.closed.data.length ? (
            <ul
              aria-label="Issues"
              className="divide-border border-border divide-y border-y"
            >
              {result.closed.data.map((issue) => (
                <IssueRow
                  base={`${base}/${result.programme.path}`}
                  issue={issue}
                  key={issue.id}
                >
                  <p className="text-sm md:col-span-3">
                    {issue.closed_no_risk ? "No risk found" : "Closed"}
                  </p>
                </IssueRow>
              ))}
            </ul>
          ) : (
            <p className="text-sm">No closed issues here.</p>
          )}
          <Pages base={base} filter={filter} last={result.closed.total_pages} />
        </section>
      ) : (
        <OpenIssues base={base} filter={filter} overview={result} />
      )}
    </Shell>
  );
}
