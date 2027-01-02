import type { OpsLogHandoverSummary } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { HandoverWarnings } from "@/components/handover-warnings";
import { KeptForm } from "@/components/kept-form";
import { Shell } from "@/components/shell";
import { WriterProvider } from "@/components/writer";
import type { Draft } from "@/lib/draft";
import { draftFor, draftLogAfterSignIn } from "@/lib/draft";
import type { HandoverListLoad } from "@/lib/handover";
import { HANDOVER_CONFLICTS, loadHandoverList } from "@/lib/handover";
import { toLocalInput } from "@/lib/log-day";
import { menuFor } from "@/lib/menu";
import { flashOn, noticeFromFlash, SIGNED_OUT_FLASH } from "@/lib/notice";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Shift handover" };

const FIELD =
  "bg-background block w-full min-h-11 rounded-md border px-2 py-1.5 text-base lg:text-sm";
const LINK =
  "hover:bg-muted inline-flex min-h-11 items-center rounded-md border px-3 text-sm";
const BUTTON =
  "bg-primary text-primary-foreground min-h-11 rounded-md px-4 text-sm font-medium";
/** Outcomes of a post whose fields were not kept as a draft. */
const KEPT_NOTHING = new Set(["too-large", "other-person", "out-of-date"]);
/** The start offered when a log has no handover yet. */
const FIRST_SHIFT_MS = 12 * 60 * 60 * 1000;

function when(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "short",
    timeStyle: "short",
  });
}

function statusOf(h: OpsLogHandoverSummary) {
  if (h.withdrawn_at) return "Withdrawn";
  return h.acknowledged_at
    ? `Acknowledged by ${h.acknowledged_by_name ?? "unknown"}, ${when(h.acknowledged_at)}`
    : "Waiting to be acknowledged";
}

function Handovers({
  base,
  handovers,
}: {
  base: string;
  handovers: OpsLogHandoverSummary[];
}) {
  if (handovers.length === 0) {
    return <p className="text-muted-foreground">No handovers yet.</p>;
  }
  return (
    <ul aria-label="Handovers" className="space-y-2">
      {handovers.map((h) => (
        <li className="bg-card rounded-md border p-3" key={h.id}>
          <a
            className="inline-block py-1 font-medium underline underline-offset-2 max-lg:min-h-11 max-lg:content-center"
            href={`${base}/log/handovers/${encodeURIComponent(h.id)}`}
          >
            {when(h.period_from)} to {when(h.period_to)}
          </a>
          <p className="text-muted-foreground text-sm">
            From {h.created_by_name ?? "unknown"}, {h.open_count} open,{" "}
            {h.closed_count} closed
          </p>
          <p className="text-sm">{statusOf(h)}</p>
          {h.withdrawn_at ? null : <HandoverWarnings handover={h} />}
        </li>
      ))}
    </ul>
  );
}

function HandoverForm({
  action,
  draft,
  logName,
  nextFrom,
}: {
  action: string;
  draft: Draft | null;
  logName: string;
  nextFrom: string | null;
}) {
  const now = new Date();
  const start = nextFrom
    ? new Date(nextFrom)
    : new Date(now.getTime() - FIRST_SHIFT_MS);
  return (
    <KeptForm
      action={action}
      className="bg-card max-w-xl space-y-3 rounded-md border p-4"
      comesBack
    >
      <h2 className="font-semibold">Hand over {logName}</h2>
      <p className="text-muted-foreground text-sm">
        Every open item is included, and the items closed during your shift.
        Times are Grenada time.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          Shift started
          <input
            className={FIELD}
            data-draft-start=""
            defaultValue={draft?.fields.from ?? toLocalInput(start)}
            name="from"
            required
            type="datetime-local"
          />
        </label>
        <label className="block text-sm">
          Shift ended
          <input
            className={FIELD}
            data-draft-start=""
            defaultValue={draft?.fields.to ?? toLocalInput(now, true)}
            name="to"
            required
            type="datetime-local"
          />
        </label>
      </div>
      <label className="block text-sm">
        Note for the next shift (optional)
        <textarea
          aria-describedby="note-readers"
          className={FIELD}
          defaultValue={draft?.fields.note}
          maxLength={2000}
          name="note"
          rows={4}
        />
      </label>
      <p className="text-muted-foreground text-sm" id="note-readers">
        Everyone who can read the handover sees this note, so keep private
        details out of it.
      </p>
      <button className={BUTTON} type="submit">
        Make handover
      </button>
    </KeptForm>
  );
}

function LogPicker({
  action,
  list,
}: {
  action: string;
  list: Extract<HandoverListLoad, { kind: "ok" }>;
}) {
  return (
    <form
      action={action}
      autoComplete="off"
      className="flex flex-wrap items-end gap-3"
      method="get"
    >
      <label className="block max-w-full min-w-0 text-sm">
        Log
        <select className={FIELD} defaultValue={list.logId ?? ""} name="log">
          {list.logs.map((l) => (
            <option key={l.id} value={l.id}>
              {l.archived ? `${l.name} (archived)` : l.name}
            </option>
          ))}
        </select>
      </label>
      <button className={LINK} type="submit">
        Show
      </button>
    </form>
  );
}

function Loaded({
  draft,
  org,
  result,
}: {
  draft: Draft | null;
  org: string;
  result: Extract<HandoverListLoad, { kind: "ok" }>;
}) {
  const base = `/${encodeURIComponent(org)}`;
  const chosen = result.logs.find((l) => l.id === result.logId);
  const pageHref = (to: number) =>
    `${base}/log/handovers?log=${encodeURIComponent(chosen?.id ?? "")}&page=${to}`;
  return (
    <>
      {result.logs.length > 1 ? (
        <LogPicker action={`${base}/log/handovers`} list={result} />
      ) : null}
      {chosen ? (
        <>
          {chosen.archived ? (
            <p className="text-muted-foreground text-sm">
              This log is archived. Its handovers can be read; no new ones can
              be made.
            </p>
          ) : (
            <HandoverForm
              action={`/api/org/${encodeURIComponent(org)}/log/${encodeURIComponent(chosen.id)}/handovers`}
              draft={draft}
              logName={chosen.name}
              nextFrom={result.nextFrom}
            />
          )}
          <Handovers base={base} handovers={result.handovers} />
          <nav aria-label="Pages" className="flex flex-wrap gap-2">
            {result.page > 1 ? (
              <a className={LINK} href={pageHref(result.page - 1)}>
                Newer handovers
              </a>
            ) : null}
            {result.hasMore ? (
              <a className={LINK} href={pageHref(result.page + 1)}>
                Older handovers
              </a>
            ) : null}
          </nav>
        </>
      ) : (
        <p className="text-muted-foreground">
          There is no open ops log. Ask an administrator.
        </p>
      )}
    </>
  );
}

export default async function HandoverListPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ log?: string; page?: string }>;
}) {
  const { org } = await params;
  const { log, page } = await searchParams;
  const here = `/${org}/log/handovers`;
  const jar = await cookies();
  const flash = flashOn(jar, here);
  const session = await requireSession(here);
  const menuRead = menuFor(session.accessToken, org);
  const read = (name: string) => jar.get(name)?.value;
  const returningLog =
    flash === SIGNED_OUT_FLASH
      ? draftLogAfterSignIn(read, session.userId)
      : undefined;
  const result = await loadHandoverList(
    session.accessToken,
    org,
    log ?? returningLog,
    Number(page ?? "1")
  );
  const menu = await menuRead;
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;
  // After a post that kept no fields, an older draft would pass for its text.
  const keptNothing = KEPT_NOTHING.has(flash?.split(".", 1)[0] ?? "");
  const draft =
    !keptNothing && result.kind === "ok" && result.logId
      ? draftFor(read, { about: result.logId, by: session.userId })
      : null;
  const said = noticeFromFlash(flash, {
    entry: {
      ok: "Handover made. The next shift can now acknowledge it.",
      conflict: HANDOVER_CONFLICTS.create,
      "other-person":
        "Somebody else signed in on this browser after the page was opened, so nothing was handed over. The note was not kept.",
      "out-of-date":
        "The page was out of date, so nothing was handed over. It is up to date now: enter it again. The note was not kept.",
    },
  });
  // The kept fields last five minutes; the refusal is announced only once.
  const own = draft?.reason && flash !== SIGNED_OUT_FLASH;
  const notice =
    own && said && !said.good
      ? { good: false, text: `Not handed over. ${draft.reason}` }
      : said;
  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={menu}
      name={session.name}
      org={org}
      title={
        result.kind === "ok"
          ? `${result.organisationName}, shift handover`
          : "Shift handover"
      }
    >
      <h1 className="text-2xl font-semibold">Shift handover</h1>
      <a className={LINK} href={`${base}/log`}>
        Back to the log
      </a>
      {notice ? (
        <p
          className={`rounded-md border px-4 py-2 text-sm ${notice.good ? "border-primary" : "border-destructive"}`}
          role={notice.good ? "status" : "alert"}
        >
          {notice.text}
        </p>
      ) : null}
      {result.kind === "ok" ? (
        <WriterProvider id={session.userId}>
          <Loaded draft={draft} org={org} result={result} />
        </WriterProvider>
      ) : (
        <p role="alert">
          {result.kind === "no-access"
            ? "The ops log is not switched on for this organisation, or your role does not include it."
            : "Handovers could not be loaded. Try again in a moment."}
        </p>
      )}
    </Shell>
  );
}
