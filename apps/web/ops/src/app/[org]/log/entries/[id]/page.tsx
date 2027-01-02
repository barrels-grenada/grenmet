import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { COMPACT_FIELD, COMPACT_LINK } from "@/components/controls";
import { FlashNotice } from "@/components/flash-notice";
import { KeptForm } from "@/components/kept-form";
import { Shell } from "@/components/shell";
import { WriterField, WriterProvider } from "@/components/writer";
import { loadLogEntry } from "@/lib/actions";
import { HANDOVER_CONFLICTS } from "@/lib/handover";
import { menuFor } from "@/lib/menu";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ops log entry" };

function when(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "short",
    timeStyle: "short",
  });
}

export default async function LogEntryPage({
  params,
}: {
  params: Promise<{ org: string; id: string }>;
}) {
  const { org, id } = await params;
  const here = `/${org}/log/entries/${id}`;
  const flash = flashOn(await cookies(), here);
  const session = await requireSession(here);
  const menuRead = menuFor(session.accessToken, org);
  const result = await loadLogEntry(session.accessToken, org, id);
  const menu = await menuRead;
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;
  const notice = noticeFromFlash(flash, {
    entry: {
      ok: "Open item updated.",
      conflict: HANDOVER_CONFLICTS.followUp,
    },
  });

  if (result.kind !== "ok") {
    return (
      <Shell
        account={session.userId}
        email={session.email}
        menu={menu}
        name={session.name}
        org={org}
        title="Ops log entry"
      >
        <h1 className="sr-only">Ops log entry</h1>
        <FlashNotice notice={notice} />
        <p role="alert">
          {result.kind === "no-access"
            ? "The ops log is not switched on for this organisation, or your role does not include it."
            : "The entry could not be loaded. Try again in a moment."}
        </p>
      </Shell>
    );
  }
  const { entry } = result;
  const isOpenItem = Boolean(entry.follow_up_at && !entry.follow_up_closed_at);

  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={menu}
      name={session.name}
      org={org}
      title={`${result.organisationName}, ops log`}
    >
      <a className={`hover:bg-muted ${COMPACT_LINK}`} href={`${base}/log`}>
        Back to the log
      </a>
      <h1 className="sr-only">Ops log entry</h1>
      <FlashNotice notice={notice} />
      <section
        aria-label="Entry"
        className="bg-card space-y-1 rounded-md border p-4"
      >
        <p className="whitespace-pre-wrap">{entry.text}</p>
        <p className="text-muted-foreground text-sm">
          {when(entry.occurred_at)}, {entry.author_name ?? entry.source}
          {entry.location ? `, ${entry.location}` : ""}
          {entry.private ? ", private" : ""}
          {entry.edited_at ? `, edited ${when(entry.edited_at)}` : ""}
        </p>
      </section>
      <WriterProvider id={session.userId}>
        <form
          action={`/api/org/${encodeURIComponent(org)}/log/entries/${encodeURIComponent(id)}/follow-up`}
          autoComplete="off"
          className="bg-card flex flex-wrap items-center gap-3 rounded-md border p-4"
          method="post"
        >
          <WriterField />
          <p className="text-sm">
            {isOpenItem
              ? "Open item: it is on every shift handover until it is closed."
              : "Not an open item."}
            {entry.follow_up_closed_at
              ? ` Closed ${when(entry.follow_up_closed_at)}.`
              : ""}
          </p>
          <input
            name="change"
            type="hidden"
            value={isOpenItem ? "close" : "open"}
          />
          <input name="version" type="hidden" value={entry.updated_at} />
          <button
            className="hover:bg-muted min-h-11 rounded-md border px-3 text-sm font-medium"
            type="submit"
          >
            {isOpenItem ? "Close open item" : "Mark as open item"}
          </button>
        </form>
        <section aria-label="Updates" className="bg-card rounded-md border p-4">
          <h2 className="mb-2 font-semibold">Updates</h2>
          {entry.comments.length === 0 ? (
            <p className="text-muted-foreground text-sm">No updates yet.</p>
          ) : (
            <ol className="space-y-1 text-sm">
              {entry.comments.map((c) => (
                <li className="flex gap-3" key={c.id}>
                  <span className="text-muted-foreground shrink-0 tabular-nums">
                    {when(c.created_at)}
                  </span>
                  <span className="min-w-0 whitespace-pre-wrap">
                    {c.text}
                    {c.author_name ? ` (${c.author_name})` : ""}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
        <KeptForm
          action={`/api/org/${encodeURIComponent(org)}/log/entries/${encodeURIComponent(id)}/comment`}
          adds
          className="bg-card space-y-2 rounded-md border p-4"
          comesBack
        >
          <h2 className="font-semibold">Add an update</h2>
          <label className="block text-sm">
            Update
            <textarea
              className={`${COMPACT_FIELD} w-full`}
              maxLength={5000}
              name="text"
              required
              rows={3}
            />
          </label>
          <button
            className="bg-primary text-primary-foreground min-h-11 rounded-md px-3 text-sm font-medium"
            type="submit"
          >
            Add update
          </button>
        </KeptForm>
      </WriterProvider>
    </Shell>
  );
}
