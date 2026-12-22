import type { OpsLogCategoryList } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { LogSelect } from "@/components/log-select";
import { Shell } from "@/components/shell";
import { loadFollowing } from "@/lib/following";
import { FLASH_COOKIE, noticeFromFlash } from "@/lib/notice";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const TITLE = "What I hear about";
export const metadata: Metadata = { title: TITLE };

const BUTTON =
  "hover:bg-muted inline-flex min-h-11 items-center rounded-md border px-3 text-sm";

function Categories({
  action,
  categories,
  logId,
}: {
  action: string;
  categories: OpsLogCategoryList;
  logId: string;
}) {
  const { data, following } = categories;
  if (!data.length) return <p>This log has no categories yet.</p>;

  const followed = new Set(following);
  const ids = new Set(data.map((c) => c.id));
  // A parent can be archived and absent from the list. Keep its children visible.
  const children = Map.groupBy(
    data.toSorted((a, b) => a.name.localeCompare(b.name, "en")),
    (c) => (c.parent_id && ids.has(c.parent_id) ? c.parent_id : null)
  );

  function branch(parent: string | null, coveredBy?: string): ReactNode {
    const rows = children.get(parent);
    if (!rows) return null;
    return (
      <ul className={parent ? "border-l pl-4" : undefined}>
        {rows.map(({ id, name }) => {
          const direct = followed.has(id);
          const label = direct ? "Stop following" : "Follow";
          return (
            <li key={id}>
              <form
                action={`${action}/categories/${encodeURIComponent(id)}/follow?log=${encodeURIComponent(logId)}`}
                className="flex flex-wrap items-center justify-between gap-2 border-t py-2"
                method="post"
              >
                <div className="min-w-0 wrap-anywhere">
                  {name}
                  {!direct && coveredBy ? (
                    <p className="text-muted-foreground text-sm">
                      Covered by {coveredBy}
                    </p>
                  ) : null}
                </div>
                <input name="following" type="hidden" value={String(!direct)} />
                <button
                  aria-label={`${label} ${name}`}
                  className={BUTTON}
                  type="submit"
                >
                  {label}
                </button>
              </form>
              {branch(id, direct ? name : coveredBy)}
            </li>
          );
        })}
      </ul>
    );
  }

  return branch(null);
}

function Choices({
  org,
  result,
}: {
  org: string;
  result: Extract<Awaited<ReturnType<typeof loadFollowing>>, { kind: "ok" }>;
}) {
  const { log, logs, summary, categories } = result;
  const action = `/api/org/${encodeURIComponent(org)}/log`;
  return (
    <div className="max-w-xl space-y-4">
      {logs.length > 1 ? (
        <form
          action={`/${encodeURIComponent(org)}/log/following`}
          className="flex flex-wrap items-end gap-3"
          method="get"
        >
          <LogSelect logId={log.id} logs={logs} />
          <button className={BUTTON} type="submit">
            Show
          </button>
        </form>
      ) : (
        <p className="font-medium">{log.name}</p>
      )}
      <form
        action={`${action}/${encodeURIComponent(log.id)}/summary`}
        className="bg-card space-y-3 rounded-md border p-4"
        method="post"
      >
        <h2 className="font-semibold">Daily summary</h2>
        <p className="text-sm">
          Once a day, the summary shows how many entries were written in the
          last 24 hours, the busiest categories and the latest lines.
        </p>
        <p>{summary.subscribed ? "You get it." : "You do not get it."}</p>
        <input
          name="subscribed"
          type="hidden"
          value={String(!summary.subscribed)}
        />
        <button className={BUTTON} type="submit">
          {summary.subscribed
            ? "Stop the daily summary"
            : "Send me the daily summary"}
        </button>
      </form>
      <section className="bg-card space-y-3 rounded-md border p-4">
        <h2 className="font-semibold">Categories</h2>
        <p className="text-sm">
          Following a category includes its subcategories. Messages come by bell
          and email according to your notification settings. You never get
          alerts for your own entries or private entries.
        </p>
        <Categories action={action} categories={categories} logId={log.id} />
      </section>
    </div>
  );
}

export default async function FollowingPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ log?: string }>;
}) {
  const { org } = await params;
  const { log } = await searchParams;
  const base = `/${encodeURIComponent(org)}/log`;
  const here = `${base}/following${log ? `?log=${encodeURIComponent(log)}` : ""}`;
  const session = await requireSession(here);
  const flash = (await cookies()).get(FLASH_COOKIE)?.value;
  const result = await loadFollowing(session.accessToken, org, log);
  if (
    result.kind === "signed-out" ||
    flash === "signed-out.follow" ||
    flash === "signed-out.subscribe"
  )
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (
    result.kind === "not-found" ||
    flash === "not-found.follow" ||
    flash === "not-found.subscribe"
  )
    notFound();
  const notice = noticeFromFlash(flash);
  const back =
    result.kind === "ok"
      ? `${base}?log=${encodeURIComponent(result.log.id)}`
      : base;
  return (
    <Shell email={session.email} name={session.name} org={org} title={TITLE}>
      <a className={BUTTON} href={back}>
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
      {result.kind === "ok" ? <Choices org={org} result={result} /> : null}
      {result.kind === "no-log" ? (
        <p>There is no open ops log. Ask an administrator.</p>
      ) : null}
      {result.kind === "no-access" || result.kind === "unavailable" ? (
        <p role="alert">
          {result.kind === "no-access"
            ? "The ops log is not switched on for this organisation, or your role does not include it."
            : "Your choices could not be loaded. Try again in a moment."}
        </p>
      ) : null}
    </Shell>
  );
}
