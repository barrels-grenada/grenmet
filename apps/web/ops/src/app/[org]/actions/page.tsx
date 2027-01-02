import { randomUUID } from "node:crypto";
import type {
  OpsLogActionPublic,
  OpsLogPerson,
  OpsLogPublic,
} from "@barrelsgd/api-client";
import type { LucideIcon } from "lucide-react";
import { Ban, Circle, CircleCheck, CircleDot } from "lucide-react";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { Late, recordPage } from "@/components/report-content";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { WriterField } from "@/components/writer";
import { airportName, shortDay, when } from "@/lib/report-format";
import { ACTIONS_ON_PAGE, loadActions, REPORT_CONFLICTS } from "@/lib/reports";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Actions" };

const DIGITS = /^\d{1,4}$/u;
const ID = /^[A-Za-z0-9_-]{1,100}$/u;
const SUMMARY =
  "hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4";

const STATES: Record<
  OpsLogActionPublic["state"],
  { icon: LucideIcon; words: string }
> = {
  open: { icon: Circle, words: "Open" },
  in_progress: { icon: CircleDot, words: "In progress" },
  done: { icon: CircleCheck, words: "Done" },
  dropped: { icon: Ban, words: "Dropped" },
};

/** Where an action can come from, by record kind. */
const SOURCES: Record<string, string> = {
  "incidents.incident": "an incident",
  "opslog.handover": "a shift handover",
  "opslog.daily_report": "a daily report",
};

/** Who does it and by when; the same fields on a new and on a given action. */
function WhoAndWhen({
  action,
  leftOut,
  people: everybody,
}: {
  action?: OpsLogActionPublic;
  /** How many people the list does not hold. */
  leftOut: number;
  people: OpsLogPerson[];
}) {
  // Private work is only for somebody who can find it.
  const people = action?.private
    ? everybody.filter((p) => p.sees_private)
    : everybody;
  const gone =
    action?.owner_id && !people.some((p) => p.id === action.owner_id);
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <label className="block">
        Who does it
        <select
          className={FIELD}
          defaultValue={action?.owner_id ?? ""}
          name="owner_id"
        >
          <option value="">Nobody named</option>
          {gone && action.owner_id ? (
            <option value={action.owner_id}>
              {action.owner_name ?? "Former member"}
            </option>
          ) : null}
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name ?? "No name on the account"}
            </option>
          ))}
        </select>
        {leftOut > 0 ? (
          <span className="text-muted-foreground text-sm">
            {leftOut} more people are not in this list.
          </span>
        ) : null}
      </label>
      <label className="block">
        Department or company
        <input
          className={FIELD}
          defaultValue={action?.team ?? ""}
          maxLength={80}
          name="team"
        />
      </label>
      <label className="block">
        Finished by
        <input
          className={FIELD}
          defaultValue={action?.due_on ?? ""}
          name="due_on"
          type="date"
        />
      </label>
    </div>
  );
}

function NewAction({
  from,
  leftOut,
  logs,
  org,
  people,
}: {
  from: { kind: string; id: string } | null;
  leftOut: number;
  logs: OpsLogPublic[];
  org: string;
  people: OpsLogPerson[];
}) {
  const first = logs.at(0);
  if (!first) return null;
  return (
    <details id="new" open={from !== null}>
      <summary className={SUMMARY}>Write an action</summary>
      <KeptForm
        action={`/api/org/${encodeURIComponent(org)}/actions`}
        className="bg-card mt-3 space-y-4 rounded-md border p-4"
        comesBack
        once={randomUUID()}
      >
        {from ? (
          <>
            <p>It comes from {SOURCES[from.kind]}, and will link to it.</p>
            <input name="source_kind" type="hidden" value={from.kind} />
            <input name="source_id" type="hidden" value={from.id} />
          </>
        ) : null}
        <label className="block">
          What has to be done
          <textarea
            className={FIELD}
            maxLength={2000}
            name="text"
            required
            rows={2}
          />
        </label>
        <WhoAndWhen leftOut={leftOut} people={people} />
        {logs.length > 1 ? (
          <label className="block">
            Log
            <select className={FIELD} data-draft-start="" name="log_id">
              {logs.map((log) => (
                <option key={log.id} value={log.id}>
                  {log.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <input
            aria-label="Log"
            data-draft-start={first.name}
            name="log_id"
            type="hidden"
            value={first.id}
          />
        )}
        <button className={BUTTON} type="submit">
          Add to the list
        </button>
      </KeptForm>
    </details>
  );
}

function StepButton({
  api,
  change,
  children,
  main = false,
  text,
  version,
}: {
  api: string;
  change: string;
  children: string;
  main?: boolean;
  /** The action, so each button says what it is for. */
  text: string;
  version: string;
}) {
  return (
    <form action={api} autoComplete="off" method="post">
      <WriterField />
      <input name="change" type="hidden" value={change} />
      <input name="version" type="hidden" value={version} />
      <button className={main ? BUTTON : LINK} type="submit">
        {children}
        <span className="sr-only">: {text}</span>
      </button>
    </form>
  );
}

function Origin({
  action,
  base,
}: {
  action: OpsLogActionPublic;
  base: string;
}) {
  const { record } = action;
  if (!record) return <span>From the log {action.log_name}</span>;
  if (!record.available) return <span>From a record you may not read</span>;
  const page = recordPage(base, record.kind, record.id);
  return page ? (
    <a className="underline underline-offset-2" href={page}>
      From {record.title}
    </a>
  ) : (
    <span>From {record.title}</span>
  );
}

function ActionRow({
  action,
  base,
  leftOut,
  made,
  org,
  people,
}: {
  action: OpsLogActionPublic;
  base: string;
  leftOut: number;
  /** Just written by this person. */
  made: boolean;
  org: string;
  people: OpsLogPerson[] | null;
}) {
  const { icon: Icon, words } = STATES[action.state];
  const api = `/api/org/${encodeURIComponent(org)}/actions/${encodeURIComponent(action.id)}/change`;
  const who = [action.owner_name, action.team].filter(Boolean).join(", ");
  const finished = action.closed_at !== null;
  return (
    <li
      className={`scroll-mt-20 space-y-3 py-5 ${made ? "bg-muted px-4" : ""}`}
      id={action.id}
    >
      <div className="space-y-1">
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Icon aria-hidden="true" className="size-4" />
            {words}
          </span>
          {made ? <strong>Just added</strong> : null}
          {action.late ? <Late /> : null}
          {action.due_on ? <span>By {shortDay(action.due_on)}</span> : null}
        </p>
        <p className="text-lg font-semibold break-words whitespace-pre-wrap">
          <a
            className="underline-offset-2 hover:underline max-lg:inline-block max-lg:min-h-11 max-lg:max-w-full max-lg:content-center"
            href={`${base}/log/entries/${encodeURIComponent(action.id)}`}
          >
            {action.text}
          </a>
        </p>
        <p className="text-muted-foreground flex flex-wrap gap-x-4">
          <span>{who || "Nobody named"}</span>
          {action.airport ? <span>{airportName(action.airport)}</span> : null}
          {action.location ? <span>{action.location}</span> : null}
          {action.private ? <span>Private</span> : null}
          <Origin action={action} base={base} />
        </p>
        {action.closed_at ? (
          <p className="break-words">
            {words} {when(action.closed_at)} by{" "}
            {action.closed_by_name ?? "unknown"}
            {action.dropped_reason ? `: ${action.dropped_reason}` : ""}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-start gap-2">
        {finished ? (
          <StepButton
            api={api}
            change="reopen"
            text={action.text}
            version={action.updated_at}
          >
            Open again
          </StepButton>
        ) : (
          <>
            <StepButton
              api={api}
              change="done"
              main
              text={action.text}
              version={action.updated_at}
            >
              Done
            </StepButton>
            {action.state === "open" ? (
              <StepButton
                api={api}
                change="start"
                text={action.text}
                version={action.updated_at}
              >
                Start
              </StepButton>
            ) : null}
          </>
        )}
        {people && !finished ? (
          <>
            <details className="open:w-full">
              <summary className={SUMMARY}>
                Who and when<span className="sr-only">: {action.text}</span>
              </summary>
              <KeptForm action={api} className="mt-3 space-y-4" comesBack>
                <input name="change" type="hidden" value="assign" />
                <input name="version" type="hidden" value={action.updated_at} />
                <input
                  name="was_owner_id"
                  type="hidden"
                  value={action.owner_id ?? ""}
                />
                <input
                  name="was_team"
                  type="hidden"
                  value={action.team ?? ""}
                />
                <input
                  name="was_due_on"
                  type="hidden"
                  value={action.due_on ?? ""}
                />
                <WhoAndWhen action={action} leftOut={leftOut} people={people} />
                <button className={BUTTON} type="submit">
                  Save
                </button>
              </KeptForm>
            </details>
            <details className="open:w-full">
              <summary className={SUMMARY}>
                Drop<span className="sr-only">: {action.text}</span>
              </summary>
              <KeptForm action={api} className="mt-3 space-y-4" comesBack>
                <input name="change" type="hidden" value="drop" />
                <input name="version" type="hidden" value={action.updated_at} />
                <label className="block">
                  Why will it not be done?
                  <input
                    className={FIELD}
                    maxLength={500}
                    name="reason"
                    required
                  />
                </label>
                <button className={BUTTON} type="submit">
                  Drop the action
                </button>
              </KeptForm>
            </details>
          </>
        ) : null}
      </div>
    </li>
  );
}

function pageQuery(finished: boolean, mine: boolean, skip = 0) {
  const query = new URLSearchParams();
  if (finished) query.set("show", "finished");
  if (mine) query.set("mine", "1");
  if (skip > 0) query.set("skip", String(skip));
  return `?${query.toString()}`;
}

export default async function ActionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{
    id?: string;
    kind?: string;
    made?: string;
    mine?: string;
    show?: string;
    skip?: string;
  }>;
}) {
  const { org } = await params;
  const asked = await searchParams;
  const finished = asked.show === "finished";
  const mine = asked.mine === "1";
  const skip = asked.skip && DIGITS.test(asked.skip) ? Number(asked.skip) : 0;
  const { id, kind } = asked;
  const from =
    kind && id && Object.hasOwn(SOURCES, kind) && ID.test(id)
      ? { kind, id }
      : null;
  const made = asked.made && ID.test(asked.made) ? asked.made : null;
  const base = `/${encodeURIComponent(org)}`;
  const views = [
    { title: "To do", finished: false, mine: false },
    { title: "Mine", finished: false, mine: true },
    { title: "Done or dropped", finished: true, mine: false },
  ];
  return (
    <ReportFrame
      load={(token) => loadActions(token, org, { finished, mine, skip })}
      org={org}
      path={`/${org}/actions`}
      title="actions"
      what="The actions"
      words={{
        "action-new": { conflict: REPORT_CONFLICTS.action },
        "action-change": { conflict: REPORT_CONFLICTS.action },
      }}
    >
      {({ logs, page, people, peopleLeftOut }) => (
        <>
          <header>
            <h1 className="text-2xl font-semibold">Actions</h1>
            <p className="flex flex-wrap items-center gap-x-4">
              {page.unfinished} to do
              {page.late > 0 ? (
                <span className="inline-flex items-center gap-2">
                  {page.late} <Late />
                </span>
              ) : null}
            </p>
            <p className="text-muted-foreground">
              What is to do stands in every shift handover and daily report
              until it is done or dropped.
            </p>
          </header>
          <nav aria-label="Which actions" className="flex flex-wrap gap-2">
            {views.map((view) => (
              <a
                aria-current={
                  view.finished === finished && view.mine === mine
                    ? "page"
                    : undefined
                }
                className={`${LINK} aria-[current=page]:border-primary aria-[current=page]:font-semibold`}
                href={`${base}/actions${pageQuery(view.finished, view.mine)}`}
                key={view.title}
              >
                {view.title}
              </a>
            ))}
          </nav>
          {people ? (
            <NewAction
              from={from}
              leftOut={peopleLeftOut}
              logs={logs}
              org={org}
              people={people}
            />
          ) : null}
          {made && !page.data.some((action) => action.id === made) ? (
            <a
              className={LINK}
              href={`${base}/log/entries/${encodeURIComponent(made)}`}
            >
              Open the action you wrote. It stands further down the list.
            </a>
          ) : null}
          {page.data.length === 0 ? (
            <p className="text-muted-foreground">
              {finished
                ? "Nothing was finished yet."
                : "No action is open in the list."}
            </p>
          ) : (
            <ul className="divide-y border-y">
              {page.data.map((action) => (
                <ActionRow
                  action={action}
                  base={base}
                  key={action.id}
                  leftOut={peopleLeftOut}
                  made={action.id === made}
                  org={org}
                  people={people}
                />
              ))}
            </ul>
          )}
          <nav aria-label="More actions" className="flex gap-2">
            {skip > 0 ? (
              <a
                className={LINK}
                href={pageQuery(
                  finished,
                  mine,
                  Math.max(0, skip - ACTIONS_ON_PAGE)
                )}
              >
                Back
              </a>
            ) : null}
            {page.count > skip + page.data.length ? (
              <a
                className={LINK}
                href={pageQuery(finished, mine, skip + ACTIONS_ON_PAGE)}
              >
                More
              </a>
            ) : null}
          </nav>
        </>
      )}
    </ReportFrame>
  );
}
