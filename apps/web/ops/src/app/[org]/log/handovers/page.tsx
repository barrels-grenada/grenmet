import type { OpsLogHandoverSummary } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { HANDOVER_CONFLICTS, loadHandoverList } from "@/lib/handover";
import { toLocalInput } from "@/lib/log-day";
import { FLASH_COOKIE, noticeFromFlash } from "@/lib/notice";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Shift handover" };

const FIELD =
  "bg-background block w-full min-h-11 rounded-md border px-2 py-1.5 text-base sm:text-sm";
const LINK =
  "hover:bg-muted inline-flex min-h-11 items-center rounded-md border px-3 text-sm";
const BUTTON =
  "bg-primary text-primary-foreground min-h-11 rounded-md px-4 text-sm font-medium";
/** The start offered when a log has no handover yet. */
const FIRST_SHIFT_MS = 12 * 60 * 60 * 1000;

function when(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "short",
    timeStyle: "short",
  });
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
            className="inline-block py-1 font-medium underline underline-offset-2"
            href={`${base}/log/handovers/${encodeURIComponent(h.id)}`}
          >
            {when(h.period_from)} to {when(h.period_to)}
          </a>
          <p className="text-muted-foreground text-sm">
            From {h.created_by_name ?? "unknown"}, {h.open_count} open,{" "}
            {h.closed_count} closed
          </p>
          <p className="text-sm">
            {h.acknowledged_at
              ? `Acknowledged by ${h.acknowledged_by_name ?? "unknown"}, ${when(h.acknowledged_at)}`
              : "Waiting to be acknowledged"}
          </p>
        </li>
      ))}
    </ul>
  );
}

export default async function HandoverListPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ log?: string }>;
}) {
  const { org } = await params;
  const { log } = await searchParams;
  const here = `/${org}/log/handovers`;
  const flash = (await cookies()).get(FLASH_COOKIE)?.value;
  const session = await requireSession(here);
  const result = await loadHandoverList(session.accessToken, org, log);
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;
  const notice = noticeFromFlash(flash, {
    entry: {
      ok: "Handover made. The next shift can now acknowledge it.",
      conflict: HANDOVER_CONFLICTS.create,
    },
  });
  const now = new Date();
  const lastEnd = result.kind === "ok" ? result.handovers[0]?.period_to : null;

  return (
    <Shell
      email={session.email}
      name={session.name}
      org={org}
      title={
        result.kind === "ok"
          ? `${result.organisationName}, shift handover`
          : "Shift handover"
      }
    >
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
        <>
          {result.logs.length > 1 ? (
            <form
              action={`${base}/log/handovers`}
              className="flex flex-wrap items-end gap-3"
              method="get"
            >
              <label className="block text-sm">
                Log
                <select
                  className={FIELD}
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
              <button className={LINK} type="submit">
                Show
              </button>
            </form>
          ) : null}
          {result.logId ? (
            <>
              <form
                action={`/api/org/${encodeURIComponent(org)}/logs/${encodeURIComponent(result.logId)}/handovers`}
                className="bg-card max-w-xl space-y-3 rounded-md border p-4"
                method="post"
              >
                <h2 className="font-semibold">
                  Hand over{" "}
                  {result.logs.find((l) => l.id === result.logId)?.name}
                </h2>
                <p className="text-muted-foreground text-sm">
                  Every open item is included, and the items closed during your
                  shift. Times are Grenada time.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm">
                    Shift started
                    <input
                      className={FIELD}
                      defaultValue={toLocalInput(
                        lastEnd
                          ? new Date(lastEnd)
                          : new Date(now.getTime() - FIRST_SHIFT_MS)
                      )}
                      name="from"
                      required
                      type="datetime-local"
                    />
                  </label>
                  <label className="block text-sm">
                    Shift ended
                    <input
                      className={FIELD}
                      defaultValue={toLocalInput(now, true)}
                      name="to"
                      required
                      type="datetime-local"
                    />
                  </label>
                </div>
                <label className="block text-sm">
                  Note for the next shift (optional)
                  <textarea
                    className={FIELD}
                    maxLength={2000}
                    name="note"
                    rows={4}
                  />
                </label>
                <button className={BUTTON} type="submit">
                  Make handover
                </button>
              </form>
              <Handovers base={base} handovers={result.handovers} />
            </>
          ) : (
            <p className="text-muted-foreground">
              There is no ops log yet. Ask an administrator.
            </p>
          )}
        </>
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
