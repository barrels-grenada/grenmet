import type { OpsLogCategoryList } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { WriterField } from "@/components/writer";
import { FOLLOWING_CONFLICT, loadFollowing } from "@/lib/log-following";

export const dynamic = "force-dynamic";

const TITLE = "What I hear about";
export const metadata: Metadata = { title: TITLE };

function Categories({
  action,
  categories: { data, following },
}: {
  action: string;
  categories: OpsLogCategoryList;
}) {
  if (data.length === 0) return <p>This log has no categories yet.</p>;

  const followed = new Set(following);
  const ids = new Set(data.map(({ id }) => id));
  const children = new Map<string | null, typeof data>();
  for (const category of data) {
    // A category still appears if the list omits its archived parent.
    const parent =
      category.parent_id && ids.has(category.parent_id)
        ? category.parent_id
        : null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(category);
    else children.set(parent, [category]);
  }

  function branch(parent: string | null, coveredBy?: string): ReactNode {
    const rows = children.get(parent);
    if (!rows) return null;
    return (
      <ul className={parent ? "border-l pl-4" : undefined}>
        {rows.map(({ id, name }) => {
          const direct = followed.has(id);
          return (
            <li key={id}>
              <form
                action={`${action}/categories/${encodeURIComponent(id)}/follow`}
                autoComplete="off"
                className="flex flex-wrap items-center justify-between gap-2 border-t py-2"
                method="post"
              >
                <div className="min-w-0 wrap-anywhere">
                  {name}
                  {coveredBy ? (
                    <p className="text-muted-foreground text-sm">
                      Covered by {coveredBy}
                    </p>
                  ) : null}
                </div>
                <WriterField />
                <input name="following" type="hidden" value={String(!direct)} />
                <button className={LINK} type="submit">
                  {direct ? "Stop following" : "Follow"}{" "}
                  <span className="sr-only">{name}</span>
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

export default async function FollowingPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ log?: string }>;
}) {
  const { org } = await params;
  const { log: selected } = await searchParams;
  const base = `/${encodeURIComponent(org)}/log`;
  const here = `${base}/following`;
  return (
    <ReportFrame
      load={(token) => loadFollowing(token, org, selected)}
      org={org}
      path={selected ? `${here}?log=${encodeURIComponent(selected)}` : here}
      title={TITLE}
      what="Log preferences"
      words={{
        "log-follow": { conflict: FOLLOWING_CONFLICT },
        "log-summary": { conflict: FOLLOWING_CONFLICT },
      }}
    >
      {(data) => {
        const query = data ? `?log=${encodeURIComponent(data.log.id)}` : "";
        const action = data
          ? `/api/org${base}/${encodeURIComponent(data.log.id)}`
          : "";
        return (
          <div className="max-w-xl space-y-4">
            <h1 className="text-2xl font-semibold">{TITLE}</h1>
            <a className={LINK} href={`${base}${query}`}>
              Back to the ops log
            </a>
            {data ? (
              <>
                {data.logs.length > 1 ? (
                  <form
                    action={here}
                    autoComplete="off"
                    className="flex flex-wrap items-end gap-3"
                    method="get"
                  >
                    <label className="block max-w-full min-w-0 text-sm">
                      Log
                      <select
                        className={FIELD}
                        defaultValue={data.log.id}
                        name="log"
                      >
                        {data.logs.map(({ id, name }) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button className={BUTTON} type="submit">
                      Show
                    </button>
                  </form>
                ) : (
                  <p className="font-medium wrap-anywhere">{data.log.name}</p>
                )}
                <form
                  action={`${action}/summary`}
                  autoComplete="off"
                  className="bg-card space-y-3 rounded-md border p-4"
                  method="post"
                >
                  <h2 className="font-semibold">Daily summary</h2>
                  <p>
                    The summary covers the last 24 hours of this log. It is sent
                    on days with new shared entries.
                  </p>
                  <p>
                    Daily summary is {data.summary.subscribed ? "on" : "off"}.
                  </p>
                  <WriterField />
                  <input
                    name="subscribed"
                    type="hidden"
                    value={String(!data.summary.subscribed)}
                  />
                  <button className={BUTTON} type="submit">
                    {data.summary.subscribed
                      ? "Stop the daily summary"
                      : "Send me the daily summary"}
                  </button>
                </form>
                <section className="bg-card space-y-3 rounded-md border p-4">
                  <h2 className="font-semibold">Categories</h2>
                  <p>Following a category also follows its subcategories.</p>
                  <Categories action={action} categories={data.categories} />
                </section>
              </>
            ) : (
              <p>There is no open ops log. Ask an administrator.</p>
            )}
          </div>
        );
      }}
    </ReportFrame>
  );
}
