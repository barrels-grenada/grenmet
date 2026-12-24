import type { OpsLogEntryPage } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { loadLogScreen } from "@/lib/actions";
import { entryCategory } from "@/lib/form-choices";
import { mayChangeLogs } from "@/lib/log-airports";
import { dayWindow, grenadaToday } from "@/lib/log-day";
import { hasSafety } from "@/lib/safety/load";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ops log" };

const FIELD = "bg-background rounded-md border px-2 py-1.5 text-sm";

function time(iso: string) {
  return new Date(iso).toLocaleTimeString("en-GB", {
    timeZone: "America/Grenada",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function Entries({
  base,
  categories,
  page,
}: {
  base: string;
  categories: Record<string, string>;
  page: OpsLogEntryPage;
}) {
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
            {entry.category_id ? `, ${entryCategory(entry, categories)}` : ""}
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
  const safetyMenu = hasSafety(session.accessToken, org);
  const airportsLink = mayChangeLogs(session.accessToken, org);
  const result = await loadLogScreen(session.accessToken, org, {
    logId: query.log,
    from: window?.from,
    to: window?.to,
    q: q || undefined,
  });
  const [safety, mayChange] = await Promise.all([safetyMenu, airportsLink]);
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;

  return (
    <Shell
      email={session.email}
      name={session.name}
      org={org}
      safety={safety}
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
        {mayChange ? (
          <a
            className="hover:bg-muted inline-block rounded-md border px-3 py-1.5 text-sm"
            href={`${base}/log/airports`}
          >
            Airports of the logs
          </a>
        ) : null}
      </div>
      {result.kind === "ok" ? (
        <>
          <form
            action={`${base}/log`}
            className="flex flex-wrap items-end gap-3"
            method="get"
          >
            {result.logs.length > 1 ? (
              <label className="block text-sm">
                Log
                <select
                  className={`${FIELD} block`}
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
          {result.page ? (
            <Entries
              base={base}
              categories={result.categories}
              page={result.page}
            />
          ) : (
            <p className="text-muted-foreground">
              There is no ops log yet. Ask an administrator.
            </p>
          )}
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
