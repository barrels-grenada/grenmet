import type { OpsLogEntryPage } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import {
  BUTTON,
  COMPACT_FIELD,
  COMPACT_LINK,
  FIELD,
} from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import { Shell } from "@/components/shell";
import { WriterProvider } from "@/components/writer";
import { loadLogScreen } from "@/lib/actions";
import type { Draft } from "@/lib/draft";
import { draftFor } from "@/lib/draft";
import { mayChangeLogs } from "@/lib/log-airports";
import { dayWindow, grenadaToday } from "@/lib/log-day";
import { LOG_START_WORDS } from "@/lib/log-start-words";
import { menuFor } from "@/lib/menu";
import {
  LOG_START_FLASH_COOKIE,
  lostCookie,
  noticeFromFlash,
} from "@/lib/notice";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ops log" };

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
              className="underline-offset-2 hover:underline max-lg:inline-block max-lg:min-h-11 max-lg:max-w-full max-lg:content-center"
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

function StartLog({ base, draft }: { base: string; draft: Draft | null }) {
  return (
    <KeptForm action={`/api/org${base}/log`} className="max-w-md" comesBack>
      <h2 className="text-lg font-semibold">Start the first ops log</h2>
      <label className="block">
        Log name
        <input
          className={FIELD}
          defaultValue={draft?.fields.name}
          maxLength={80}
          name="name"
          required
        />
      </label>
      <label className="block">
        Entry edits
        <select
          className={FIELD}
          defaultValue={
            draft?.fields.edit_rule === "append_only" ? "append_only" : "open"
          }
          name="edit_rule"
        >
          <option value="open">Authors can edit their entries</option>
          <option value="append_only">Add updates only</option>
        </select>
      </label>
      <button className={BUTTON} type="submit">
        Start log
      </button>
    </KeptForm>
  );
}

function LogStart({
  account,
  base,
  canStart,
  empty,
  jar,
  org,
}: {
  account: string;
  base: string;
  canStart: boolean;
  empty: boolean;
  jar: Awaited<ReturnType<typeof cookies>>;
  org: string;
}) {
  const flash = jar.get(LOG_START_FLASH_COOKIE)?.value;
  const notice = noticeFromFlash(
    flash ?? jar.get(lostCookie(`/${org}/log`))?.value,
    {
      "log-start": {
        conflict: LOG_START_WORDS.conflict,
        unsure:
          "We could not confirm whether the log was started. Check the log page or send the same name and entry edits again.",
      },
    }
  );
  const draft = draftFor((name) => jar.get(name)?.value, {
    about: `${org}/log`,
    by: account,
  });

  const reason =
    flash === "invalid.log-start" || flash === "conflict.log-start"
      ? draft?.reason
      : undefined;

  return (
    <>
      {notice ? (
        <p role={notice.good ? "status" : "alert"}>{reason || notice.text}</p>
      ) : null}
      {canStart && (empty || draft) ? (
        <WriterProvider id={account}>
          <StartLog base={base} draft={draft} />
        </WriterProvider>
      ) : null}
      {draft?.fields.name && !canStart ? (
        <p>Log name from your last submission: {draft.fields.name}</p>
      ) : null}
      {empty && !canStart ? (
        <p className="text-muted-foreground">
          There is no ops log yet. Ask an administrator.
        </p>
      ) : null}
    </>
  );
}

function LogLinks({
  base,
  logId,
  mayChange,
}: {
  base: string;
  logId: string | null;
  mayChange: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <a className={`hover:bg-muted ${COMPACT_LINK}`} href={base}>
        Back to Now
      </a>
      <a
        className={`hover:bg-muted ${COMPACT_LINK}`}
        href={`${base}/log/handovers`}
      >
        Shift handover
      </a>
      {logId ? (
        <a
          className={`hover:bg-muted ${COMPACT_LINK}`}
          href={`${base}/log/following?log=${encodeURIComponent(logId)}`}
        >
          What I hear about
        </a>
      ) : null}
      {mayChange ? (
        <a
          className={`hover:bg-muted ${COMPACT_LINK}`}
          href={`${base}/log/airports`}
        >
          Airports of the logs
        </a>
      ) : null}
    </div>
  );
}

export default async function LogPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ date?: string; log?: string; q?: string }>;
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
  const menuRead = menuFor(session.accessToken, org);
  const airportsLink = mayChangeLogs(session.accessToken, org);
  const result = await loadLogScreen(session.accessToken, org, {
    logId: query.log,
    from: window?.from,
    to: window?.to,
    q: q || undefined,
  });
  const [menu, mayChange] = await Promise.all([menuRead, airportsLink]);
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;

  const jar = await cookies();

  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={menu}
      name={session.name}
      org={org}
      title={
        result.kind === "ok" ? `${result.organisationName}, ops log` : "Ops log"
      }
    >
      <h1 className="text-2xl font-semibold">Ops log</h1>
      <LogLinks
        base={base}
        logId={result.kind === "ok" ? result.logId : null}
        mayChange={mayChange}
      />
      <LogStart
        account={session.userId}
        base={base}
        canStart={result.kind === "ok" && mayChange}
        empty={result.kind === "ok" && !result.logId}
        jar={jar}
        org={org}
      />
      {result.kind === "ok" ? (
        <>
          <form
            action={`${base}/log`}
            autoComplete="off"
            className="flex flex-wrap items-end gap-3"
            method="get"
          >
            {result.logs.length > 1 ? (
              <label className="block max-w-full min-w-0 text-sm">
                Log
                <select
                  className={`${COMPACT_FIELD} block`}
                  defaultValue={result.logId ?? ""}
                  name="log"
                >
                  {result.logs.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="block max-w-full min-w-0 text-sm">
              Day
              <input
                className={`${COMPACT_FIELD} block`}
                defaultValue={date}
                name="date"
                type="date"
              />
            </label>
            <label className="block max-w-full min-w-0 text-sm">
              Search
              <input
                className={`${COMPACT_FIELD} block`}
                defaultValue={q}
                maxLength={200}
                name="q"
              />
            </label>
            <button
              className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-sm font-medium max-lg:min-h-11"
              type="submit"
            >
              Show
            </button>
          </form>
          {result.page ? <Entries base={base} page={result.page} /> : null}
          {result.page?.next_cursor ? (
            <p className="text-muted-foreground text-sm">
              Showing the newest {result.page.data.length}. Narrow the day or
              search to see older ones.
            </p>
          ) : null}
        </>
      ) : (
        <p role="alert">
          {result.kind === "no-access"
            ? "The ops log is not switched on for this organisation, or your role does not include it."
            : "The ops log could not be loaded. Try again in a moment."}
        </p>
      )}
    </Shell>
  );
}
