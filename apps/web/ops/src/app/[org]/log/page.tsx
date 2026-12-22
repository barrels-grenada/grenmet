import type { OpsLogEntryPage } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { loadLogScreen } from "@/lib/actions";
import { dayWindow, grenadaToday } from "@/lib/log-day";
import { FLASH_COOKIE, LOG_NAME_TAKEN, noticeFromFlash } from "@/lib/notice";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ops log" };

const FIELD = "bg-background rounded-md border px-2 py-1.5 text-sm";

function StartLog({ base }: { base: string }) {
  return (
    <form
      action={`/api/org${base}/log`}
      aria-label="Start a log"
      className="bg-card flex flex-wrap items-end gap-3 rounded-md border p-3"
      method="post"
    >
      <label className="block text-sm">
        Log name
        <input
          className={`${FIELD} block`}
          maxLength={80}
          name="name"
          required
        />
      </label>
      <label className="block min-w-0 text-sm">
        Who may change an entry?
        <select
          className={`${FIELD} block w-full`}
          defaultValue="open"
          name="edit_rule"
        >
          <option value="open">The author may edit it</option>
          <option value="append_only">No one. Add updates only</option>
        </select>
      </label>
      <button
        className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-sm font-medium"
        type="submit"
      >
        Start a log
      </button>
    </form>
  );
}

function time(iso: string) {
  return new Date(iso).toLocaleTimeString("en-GB", {
    timeZone: "America/Grenada",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function Entries({ base, page }: { base: string; page: OpsLogEntryPage }) {
  if (page.data.length === 0) {
    return <p className="text-muted-foreground">No entries match.</p>;
  }
  return (
    <ul aria-label="Entries" className="space-y-2">
      {page.data.map((entry) => (
        <li className="bg-card rounded-md border p-3" key={entry.id}>
          <p className="text-sm">
            <span className="text-muted-foreground tabular-nums">
              {time(entry.occurred_at)}
            </span>{" "}
            <a
              className="underline-offset-2 hover:underline"
              href={`${base}/log/entries/${encodeURIComponent(entry.id)}`}
            >
              {entry.text.length > 200
                ? `${entry.text.slice(0, 200)}...`
                : entry.text}
            </a>
          </p>
          <p className="text-muted-foreground text-xs">
            {entry.author_name ?? entry.source}
            {entry.location ? `, ${entry.location}` : ""}
            {entry.private ? ", private" : ""}
            {entry.follow_up_at && !entry.follow_up_closed_at
              ? ", open item"
              : ""}
            {entry.comment_count > 0
              ? `, ${entry.comment_count} update${entry.comment_count === 1 ? "" : "s"}`
              : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** The empty state, and the way to start a log. */
function LogSetup({
  base,
  hasLog,
  open,
  showForm,
}: {
  base: string;
  hasLog: boolean;
  open: boolean;
  showForm: boolean;
}) {
  return (
    <>
      {hasLog ? null : (
        <div className="text-muted-foreground">
          <p>There is no open ops log.</p>
          {showForm ? null : (
            <p>Ask a log supervisor or an administrator to start one.</p>
          )}
        </div>
      )}
      {showForm ? null : (
        <a className="text-sm underline" href={`${base}/log?start=1`}>
          Log supervisors can start a log here
        </a>
      )}
      {showForm && hasLog ? (
        <details open={open}>
          <summary className="mb-2 cursor-pointer text-sm font-medium">
            Start another log
          </summary>
          <StartLog base={base} />
        </details>
      ) : null}
      {showForm && !hasLog ? <StartLog base={base} /> : null}
    </>
  );
}

/** One log's day: which log, which day, a search, and the entries. */
function LogDay({
  base,
  date,
  logId,
  logs,
  page,
  q,
}: {
  base: string;
  date: string;
  logId: string | null;
  logs: { id: string; name: string }[];
  page: OpsLogEntryPage;
  q: string;
}) {
  return (
    <>
      <form
        action={`${base}/log`}
        className="flex flex-wrap items-end gap-3"
        method="get"
      >
        {logs.length === 1 ? (
          <span className="self-center font-medium">{logs[0]?.name}</span>
        ) : null}
        {logs.length > 1 ? (
          <label className="block text-sm">
            Log
            <select
              className={`${FIELD} block`}
              defaultValue={logId ?? ""}
              name="log"
            >
              {logs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block text-sm">
          Day
          <input
            className={`${FIELD} block`}
            defaultValue={date}
            name="date"
            type="date"
          />
        </label>
        <label className="block text-sm">
          Search
          <input
            className={`${FIELD} block`}
            defaultValue={q}
            maxLength={200}
            name="q"
          />
        </label>
        <button
          className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-sm font-medium"
          type="submit"
        >
          Show
        </button>
      </form>
      <Entries base={base} page={page} />
      {page.next_cursor ? (
        <p className="text-muted-foreground text-sm">
          Showing the newest {page.data.length}. Narrow the day or search to see
          older ones.
        </p>
      ) : null}
    </>
  );
}

/** What the last "start a log" post came to. */
function LogNotice({ flash }: { flash: string | undefined }) {
  const notice = flash?.endsWith(".log")
    ? noticeFromFlash(flash, { log: { conflict: LOG_NAME_TAKEN } })
    : null;
  return notice ? (
    <p
      className={`rounded-md border px-4 py-2 text-sm ${notice.good ? "border-primary" : "border-destructive"}`}
      role={notice.good ? "status" : "alert"}
    >
      {notice.text}
    </p>
  ) : null;
}

export default async function LogPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{
    date?: string;
    log?: string;
    q?: string;
    start?: string;
  }>;
}) {
  const { org } = await params;
  const query = await searchParams;
  const date = dayWindow(query.date ?? "")
    ? (query.date as string)
    : grenadaToday();
  const window = dayWindow(date);
  const q = (query.q ?? "").trim().slice(0, 200);
  const here = `/${org}/log`;
  const session = await requireSession(here);
  const result = await loadLogScreen(session.accessToken, org, {
    logId: query.log,
    from: window?.from,
    to: window?.to,
    q: q || undefined,
  });
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;
  const flash = (await cookies()).get(FLASH_COOKIE)?.value;
  // Membership omits delegated log roles. Opening the form grants no access.
  const showForm =
    result.kind === "ok" &&
    (result.isAdminOrOwner ||
      (query.start === "1" && flash !== "forbidden.log"));

  return (
    <Shell
      email={session.email}
      name={session.name}
      org={org}
      title={
        result.kind === "ok" ? `${result.organisationName}, ops log` : "Ops log"
      }
    >
      <div className="flex flex-wrap gap-2">
        <a
          className="hover:bg-muted inline-block rounded-md border px-3 py-1.5 text-sm"
          href={base}
        >
          Back to Now
        </a>
        <a
          className="hover:bg-muted inline-block rounded-md border px-3 py-1.5 text-sm"
          href={`${base}/log/handovers`}
        >
          Shift handover
        </a>
      </div>
      <LogNotice flash={flash} />
      {result.kind === "ok" ? (
        <>
          <LogSetup
            base={base}
            hasLog={result.page !== null}
            open={query.start === "1"}
            showForm={showForm}
          />
          {result.page ? (
            <LogDay
              base={base}
              date={date}
              logId={result.logId}
              logs={result.logs}
              page={result.page}
              q={q}
            />
          ) : null}
        </>
      ) : null}
      {result.kind === "ok" ? null : (
        <p role="alert">
          {result.kind === "no-access"
            ? result.message
            : "The ops log could not be loaded. Try again in a moment."}
        </p>
      )}
    </Shell>
  );
}
