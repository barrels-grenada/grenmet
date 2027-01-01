import type { Metadata } from "next";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { LeaseState, LeaseWarnings } from "@/components/tenancies/lease-state";
import type { LeaseFilter } from "@/lib/tenancies/data";
import { loadTenancies } from "@/lib/tenancies/data";
import { ENDING_DAYS } from "@/lib/tenancies/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Tenants" };

const SHOW: Record<string, { filter: LeaseFilter; words: string }> = {
  all: { filter: {}, words: "All tenancies" },
  active: { filter: { state: "active" }, words: "Active" },
  ending: {
    filter: { ending_in_days: ENDING_DAYS },
    words: `End date within ${ENDING_DAYS} days, or passed`,
  },
  uninsured: { filter: { uninsured: true }, words: "Without valid insurance" },
  notice: { filter: { state: "ending" }, words: "Notice given" },
  draft: { filter: { state: "draft" }, words: "Drafts" },
  ended: { filter: { state: "ended" }, words: "Ended" },
};

/** The pages beside the tenancies, each for the people whose role has it. */
const BESIDE = [
  ["tenancies.units.read", "units", "Units"],
  ["tenancies.tenants.read", "companies", "Companies"],
  ["tenancies.templates.read", "lists", "Check lists"],
] as const;

export default async function TenanciesPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ q?: string | string[]; show?: string | string[] }>;
}) {
  const { org } = await params;
  const asked = await searchParams;
  const show =
    typeof asked.show === "string" && Object.hasOwn(SHOW, asked.show)
      ? asked.show
      : "all";
  const q = typeof asked.q === "string" ? asked.q.trim().slice(0, 120) : "";
  const base = `/${encodeURIComponent(org)}/tenancies`;
  return (
    <ReportFrame
      load={(token) =>
        loadTenancies(token, org, {
          ...SHOW[show]?.filter,
          ...(q ? { q } : {}),
        })
      }
      org={org}
      part="Tenants"
      path={`/${org}/tenancies`}
      title="tenants"
      what="The tenancies"
    >
      {({ can, page }) => (
        <>
          <h1 className="text-2xl font-semibold">Tenants</h1>
          <div className="flex flex-wrap gap-3">
            {can.has("tenancies.leases.create") ? (
              <a className={BUTTON} href={`${base}/new`}>
                Draft a tenancy
              </a>
            ) : null}
            {BESIDE.map(([right, path, words]) =>
              can.has(right) ? (
                <a className={LINK} href={`${base}/${path}`} key={path}>
                  {words}
                </a>
              ) : null
            )}
          </div>
          {can.has("tenancies.people.export") ? (
            <p>
              The export of what is held about one person has no screen yet. Ask
              an administrator.
            </p>
          ) : null}
          {page ? (
            <section aria-labelledby="list" className="space-y-4">
              <h2 className="text-lg font-semibold" id="list">
                {SHOW[show]?.words}
              </h2>
              <form
                action={base}
                autoComplete="off"
                className="flex max-w-xl flex-wrap items-end gap-3"
              >
                <label className="block">
                  Show
                  <select className={FIELD} defaultValue={show} name="show">
                    {Object.entries(SHOW).map(([key, { words }]) => (
                      <option key={key} value={key}>
                        {words}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  Company or unit (optional)
                  <input
                    className={FIELD}
                    defaultValue={q}
                    maxLength={120}
                    name="q"
                    type="search"
                  />
                </label>
                <button className={LINK} type="submit">
                  Show
                </button>
              </form>
              {page.data.length === 0 ? <p>Nothing here.</p> : null}
              {page.count > page.data.length ? (
                <p>
                  The first {page.data.length} of {page.count}. Search to find
                  another one.
                </p>
              ) : null}
              <ul className="divide-y">
                {page.data.map((lease) => (
                  <li className="space-y-1 py-4" key={lease.id}>
                    <a
                      className="inline-flex min-h-12 max-w-full min-w-0 items-center text-lg font-semibold underline underline-offset-2"
                      href={`${base}/${encodeURIComponent(lease.id)}`}
                    >
                      {lease.unit_code} {lease.unit_name}, {lease.company_name}
                    </a>
                    <LeaseState lease={lease} />
                    <LeaseWarnings lease={lease} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </ReportFrame>
  );
}
