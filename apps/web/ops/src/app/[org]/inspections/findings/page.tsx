import { randomUUID } from "node:crypto";
import type { FindingPage, FindingPublic } from "@barrelsgd/api-client";
import { TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import type { PlaceAsked } from "@/lib/inspections/finding-words";
import {
  isOverdue,
  openFor,
  placeAsked,
  placeValue,
  whoHasIt,
} from "@/lib/inspections/finding-words";
import type { FindingStep } from "@/lib/inspections/findings";
import {
  CHECK_CONFLICT,
  FINDINGS_ON_PAGE,
  loadFindings,
  ORDER_CONFLICT,
} from "@/lib/inspections/findings";
import { SEVERITY_WORDS } from "@/lib/inspections/words";
import { shortDay, when } from "@/lib/report-format";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Open findings" };

/** The worst first, as the list itself. */
const LEVELS = ["critical", "high", "medium", "low"] as const;

const PAGE = /^[1-9]\d{0,3}$/u;

function Totals({
  counts,
  whole,
}: {
  counts: FindingPage["by_severity"];
  /** Whether this person may read every finding. */
  whole: boolean;
}) {
  const all = LEVELS.reduce((sum, level) => sum + (counts[level] ?? 0), 0);
  if (all === 0) {
    return (
      <p>There are no open findings{whole ? "" : " that you may read"}.</p>
    );
  }
  return (
    <p>
      {all === 1 ? "1 open finding" : `${all} open findings`} in all places:{" "}
      {LEVELS.filter((level) => counts[level])
        .map((level) => `${counts[level]} ${SEVERITY_WORDS[level]}`)
        .join(", ")}
      .
    </p>
  );
}

/** A plain form, so that it works without scripts and the address can be kept. */
function Filter({
  base,
  place,
  places,
}: {
  base: string;
  place: PlaceAsked;
  places: FindingPage["by_place"];
}) {
  const now = placeValue(place);
  const choices = places.map(({ count, location }) => ({
    count,
    name: location ?? "No place given",
    value: placeValue(
      location === null ? { kind: "none" } : { kind: "at", name: location }
    ),
  }));
  const listed = !now || choices.some(({ value }) => value === now);
  return (
    <form
      action={base}
      autoComplete="off"
      className="flex flex-wrap items-end gap-3"
    >
      <label className="block max-w-full min-w-60">
        Place
        <select className={FIELD} defaultValue={now} key={now} name="place">
          <option value="">All places</option>
          {listed ? null : (
            <option value={now}>
              {place.kind === "at" ? place.name : "No place given"} (0)
            </option>
          )}
          {choices.map(({ count, name, value }) => (
            <option key={value} value={value}>
              {name} ({count})
            </option>
          ))}
        </select>
      </label>
      <button className={BUTTON} type="submit">
        Show
      </button>
    </form>
  );
}

/** An empty list: nothing open here, or only a page that is no longer there. */
function Nothing({
  count,
  hasPlaces,
  whole,
}: {
  count: number;
  hasPlaces: boolean;
  whole: boolean;
}) {
  if (count > 0) {
    return <p>The list became shorter. Go to the page before.</p>;
  }
  return hasPlaces ? (
    <p>Nothing is open here now{whole ? "" : " that you may read"}.</p>
  ) : null;
}

function Links({
  finding,
  org,
  orders,
}: {
  finding: FindingPublic;
  org: string;
  /** Whether this person may open work orders. */
  orders: boolean;
}) {
  const { inspection_id, title, work_order_id, work_order_number } = finding;
  return (
    <div className="flex flex-wrap gap-2">
      {inspection_id ? (
        <a
          className={LINK}
          href={`${org}/inspections/${encodeURIComponent(inspection_id)}`}
        >
          Inspection <span className="sr-only">{title}</span>
        </a>
      ) : null}
      {work_order_id && !orders ? <p>Work order {work_order_number}</p> : null}
      {work_order_id && orders ? (
        <a
          className={LINK}
          href={`${org}/work/${encodeURIComponent(work_order_id)}`}
        >
          Work order {work_order_number}{" "}
          <span className="sr-only">{title}</span>
        </a>
      ) : null}
    </div>
  );
}

/** One press asks for the work; FastAPI makes one order however often it is pressed. */
function AskForWork({
  finding,
  org,
  page,
  place,
}: {
  finding: FindingPublic;
  org: string;
  page: number;
  place: PlaceAsked;
}) {
  return (
    <KeptForm
      action={`/api/org${org}/inspections/findings/${encodeURIComponent(finding.id)}/order`}
      // Two at once: the first would read the page again before the second answers.
      last
      // Not kept by FastAPI, which makes one order anyway: it picks the words.
      once={randomUUID()}
    >
      <input name="page" type="hidden" value={page} />
      <input name="place" type="hidden" value={placeValue(place)} />
      <button className={BUTTON} type="submit">
        Ask for a work order <span className="sr-only">{finding.title}</span>
      </button>
    </KeptForm>
  );
}

const CHECKS: Record<
  FindingStep,
  { label: string; save: string; words: string }
> = {
  "not-solved": {
    label: "What is still wrong?",
    save: "Save that it is still there",
    words: "The fault is still there",
  },
  solve: {
    label: "What did you see?",
    save: "Mark it as solved",
    words: "It is solved",
  },
};

/** One outcome of a check. Closed, so that nothing is chosen beforehand. */
function Check({
  finding,
  org,
  page,
  place,
  step,
}: {
  finding: FindingPublic;
  org: string;
  page: number;
  place: PlaceAsked;
  step: FindingStep;
}) {
  const { label, save, words } = CHECKS[step];
  return (
    <details className="open:w-full">
      <summary className={`${LINK} cursor-pointer`}>
        {words} <span className="sr-only">{finding.title}</span>
      </summary>
      <KeptForm
        action={`/api/org${org}/inspections/findings/${encodeURIComponent(finding.id)}/${step}`}
        className="bg-card mt-3 space-y-4 rounded-md border p-4"
        comesBack
        // Not kept by FastAPI; a second send is known by its note.
        once={randomUUID()}
      >
        <input name="page" type="hidden" value={page} />
        <input name="place" type="hidden" value={placeValue(place)} />
        <input name="state_key" type="hidden" value={finding.state_key} />
        <label className="block">
          {label}
          <textarea
            className={FIELD}
            maxLength={2000}
            name="note"
            required
            rows={2}
          />
        </label>
        <button className={BUTTON} type="submit">
          {save}
        </button>
      </KeptForm>
    </details>
  );
}

/** What FastAPI says this person can record. */
function Checks({
  me,
  ...part
}: {
  finding: FindingPublic;
  me: string;
  org: string;
  page: number;
  place: PlaceAsked;
}) {
  const {
    awaiting_check,
    can_mark_not_solved,
    can_solve,
    status,
    work_order_repaired_by,
  } = part.finding;
  const ownRepair =
    work_order_repaired_by === me && (status === "open" || awaiting_check);
  if (!(can_solve || can_mark_not_solved || ownRepair)) return null;
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      {ownRepair ? (
        <p>You did the repair, so somebody else says that it is solved.</p>
      ) : null}
      {can_solve ? <Check {...part} step="solve" /> : null}
      {can_mark_not_solved ? <Check {...part} step="not-solved" /> : null}
    </div>
  );
}

function Row({
  checks,
  children,
  finding,
  me,
  now,
  orders,
  org,
}: {
  /** Under the rest, over the whole width. */
  checks?: React.ReactNode;
  children?: React.ReactNode;
  finding: FindingPublic;
  me: string;
  now: number;
  orders: boolean;
  org: string;
}) {
  const late = isOverdue(finding.solve_before, now);
  const day = shortDay(finding.solve_before);
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
      <div className="min-w-0 flex-1 basis-80 space-y-1">
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <strong>{SEVERITY_WORDS[finding.severity]}</strong>
          <span>{openFor(finding.raised_at, now)}</span>
          {late ? (
            <span className="inline-flex items-center gap-1.5 font-medium">
              <TriangleAlert aria-hidden="true" className="size-4" />
              Late: to be solved by {day}
            </span>
          ) : (
            <span>To be solved by {day}</span>
          )}
        </p>
        <p className="text-lg font-semibold break-words">{finding.title}</p>
        <p className="break-words">{finding.location || "No place given"}</p>
        <p className="break-words">Who has it: {whoHasIt(finding, me)}</p>
        <p className="text-muted-foreground break-words">
          Found {when(finding.raised_at)}
          {finding.raised_by_name ? ` by ${finding.raised_by_name}` : ""}
          {finding.safety_case_reference
            ? `. Safety issue ${finding.safety_case_reference}`
            : ""}
        </p>
      </div>
      <div className="space-y-3">
        <Links finding={finding} orders={orders} org={org} />
        {children}
      </div>
      {checks}
    </li>
  );
}

function Turn({
  base,
  count,
  page,
  place,
}: {
  base: string;
  count: number;
  page: number;
  place: PlaceAsked;
}) {
  const last = Math.max(1, Math.ceil(count / FINDINGS_ON_PAGE));
  const to = (n: number) =>
    `${base}?${new URLSearchParams({ page: String(n), place: placeValue(place) })}`;
  return last === 1 && page === 1 ? null : (
    <nav aria-label="Pages" className="flex flex-wrap items-center gap-3">
      {page > 1 ? (
        <a className={LINK} href={to(Math.min(page - 1, last))}>
          Page before
        </a>
      ) : null}
      <span>
        Page {page} of {last}
      </span>
      {page < last ? (
        <a className={LINK} href={to(page + 1)}>
          Next page
        </a>
      ) : null}
    </nav>
  );
}

export default async function FindingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ page?: string; place?: string | string[] }>;
}) {
  const { org } = await params;
  const asked = await searchParams;
  const place = placeAsked(asked.place);
  const page = PAGE.test(asked.page ?? "") ? Number(asked.page) : 1;
  const path = `/${org}/inspections/findings`;
  const { userId } = await requireSession(path);
  const home = `/${encodeURIComponent(org)}`;
  const base = `${home}/inspections/findings`;
  const now = Date.now();
  return (
    <ReportFrame
      load={(token) => loadFindings(token, org, { page, place })}
      org={org}
      part="Inspections"
      path={path}
      title="open findings"
      what="The findings"
      words={{
        "finding-not-solved": { conflict: CHECK_CONFLICT },
        "finding-order": { conflict: ORDER_CONFLICT },
        "finding-solve": {
          conflict: CHECK_CONFLICT,
          forbidden:
            "This was not saved. You did the repair, or checking is not part of your role.",
        },
      }}
    >
      {({ by_place, by_severity, count, data, may, reads }) => (
        <>
          <header className="space-y-2">
            <a className={LINK} href={`${home}/inspections`}>
              Inspections
            </a>
            <h1 className="text-2xl font-semibold">Open findings</h1>
            <p>
              As of {when(new Date(now).toISOString())}. What happens to a work
              order shows here about a minute later.
            </p>
            <a
              className={LINK}
              href={`${base}?${new URLSearchParams({ page: String(page), place: placeValue(place) })}`}
            >
              Read the list again
            </a>
            <Totals counts={by_severity} whole={reads.persons} />
            {reads.persons ? null : (
              <p>
                Findings about the work of one person are left out, here and in
                the counts, unless you raised them or started the inspection
                yourself. Your role may not read them.
              </p>
            )}
          </header>
          <Filter base={base} place={place} places={by_place} />
          {data.length === 0 ? (
            <Nothing
              count={count}
              hasPlaces={by_place.length > 0}
              whole={reads.persons}
            />
          ) : null}
          <ol className="divide-y">
            {data.map((finding) => (
              <Row
                checks={
                  may.check ? (
                    <Checks
                      finding={finding}
                      me={userId}
                      org={home}
                      page={page}
                      place={place}
                    />
                  ) : null
                }
                finding={finding}
                key={finding.id}
                me={userId}
                now={now}
                orders={reads.orders}
                org={home}
              >
                {may.order && finding.status === "open" ? (
                  <AskForWork
                    finding={finding}
                    org={home}
                    page={page}
                    place={place}
                  />
                ) : null}
              </Row>
            ))}
          </ol>
          <Turn base={base} count={count} page={page} place={place} />
          <p className="text-muted-foreground">
            The worst stand first, then the oldest. A finding that is solved, or
            accepted as it is, is not in this list.
          </p>
        </>
      )}
    </ReportFrame>
  );
}
