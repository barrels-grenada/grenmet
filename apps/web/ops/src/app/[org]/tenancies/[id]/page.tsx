import type { Metadata } from "next";
import { LINK, ReportFrame } from "@/components/report-frame";
import { Documents, Items, Moves } from "@/components/tenancies/lease-parts";
import { LeaseState } from "@/components/tenancies/lease-state";
import { pageNumber } from "@/components/tickets/parts";
import { longDay } from "@/lib/report-format";
import { loadTenancy } from "@/lib/tenancies/data";
import { CHECK_WORDS, running } from "@/lib/tenancies/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Tenancy" };

export default async function TenancyPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; org: string }>;
  searchParams: Promise<{
    history?: string | string[];
    outstanding?: string | string[];
  }>;
}) {
  const { id, org } = await params;
  const query = await searchParams;
  const historyPage = pageNumber(query.history);
  const outstandingPage = pageNumber(query.outstanding);
  const slug = encodeURIComponent(org);
  const base = `/${slug}/tenancies`;
  const page = `${base}/${encodeURIComponent(id)}`;
  const api = `/api/org${page}`;
  return (
    <ReportFrame
      load={(token) =>
        loadTenancy(token, org, id, historyPage, outstandingPage)
      }
      org={org}
      part="Tenants"
      path={`/${org}/tenancies/${id}`}
      title="tenancy"
      what="The tenancies"
    >
      {({ can, checks, documents, items, lease, outstanding, people }) => (
        <>
          <a className={LINK} href={base}>
            Tenants
          </a>
          <h1 className="text-2xl font-semibold break-words">
            {lease.company_name}
          </h1>
          <p className="text-lg break-words">
            {lease.unit_code} {lease.unit_name}
          </p>
          <LeaseState lease={lease} />
          <p>Agreed notice: {lease.notice_days} days</p>
          {lease.ended_on ? (
            <p className="break-words">
              Ended on {longDay(lease.ended_on)}
              {lease.end_reason ? `: ${lease.end_reason}` : ""}
            </p>
          ) : null}
          <Moves
            api={api}
            can={can}
            lease={lease}
            outstandingCount={outstanding?.count ?? null}
          />
          {running(lease) && can.has("tenancies.leases.create") ? (
            <a
              className={LINK}
              href={`${base}/new?after=${encodeURIComponent(id)}`}
            >
              Draft the next tenancy
            </a>
          ) : null}
          {checks ? (
            <section aria-labelledby="checks" className="space-y-3">
              <h2 className="text-lg font-semibold" id="checks">
                Hand-over checks
              </h2>
              {checks.length === 0 ? <p>No check was started.</p> : null}
              <ul className="space-y-1">
                {checks.map((check) => (
                  <li key={check.id}>
                    {CHECK_WORDS[check.kind]}:{" "}
                    {check.confirmed_at ? "confirmed" : "not confirmed yet"}
                  </li>
                ))}
              </ul>
              <a className={LINK} href={`${page}/check`}>
                Open the checks
              </a>
            </section>
          ) : null}
          {items && outstanding ? (
            <Items
              api={api}
              can={can}
              items={items}
              lease={lease}
              outstanding={outstanding}
              page={page}
              people={people}
            />
          ) : null}
          {documents ? (
            <Documents
              api={api}
              can={can}
              documents={documents}
              lease={lease}
              photos={`/api/photos/${slug}`}
            />
          ) : null}
        </>
      )}
    </ReportFrame>
  );
}
