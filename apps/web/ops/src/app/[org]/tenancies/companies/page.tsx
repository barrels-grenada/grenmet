import type { TenancyTenantPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { Text, Tick } from "@/components/tenancies/fields";
import { Find } from "@/components/tenancies/find";
import { loadCompanies } from "@/lib/tenancies/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Companies" };

/** Beyond this many the page asks for a search. */
const MOST = 50;

function CompanyFields({
  company,
}: Readonly<{ company?: TenancyTenantPublic }>) {
  const shown = company !== undefined;
  return (
    <>
      <Text
        label="Name of the company"
        most={200}
        name="company_name"
        shown={shown}
        value={company?.company_name}
      />
      <Text
        hint="For example car rental, food or cargo handling."
        label="What the company does"
        most={240}
        name="activity"
        shown={shown}
        value={company?.activity}
      />
      {company ? (
        <Tick
          label="It can start a new tenancy"
          name="active"
          on={company.active ?? true}
        />
      ) : null}
    </>
  );
}

export default async function CompaniesPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { org } = await params;
  const asked = (await searchParams).q;
  const q = typeof asked === "string" ? asked.trim().slice(0, 120) : "";
  const base = `/${encodeURIComponent(org)}/tenancies`;
  const api = `/api/org${base}/register`;
  return (
    <ReportFrame
      load={(token) => loadCompanies(token, org, q || undefined)}
      org={org}
      part="Tenants"
      path={`/${org}/tenancies/companies`}
      title="companies"
      what="The companies"
    >
      {({ can, page }) => (
        <>
          <a className={LINK} href={base}>
            Tenants
          </a>
          <h1 className="text-2xl font-semibold">Companies</h1>
          <Find action={`${base}/companies`} label="Name or activity" q={q} />
          {can.has("tenancies.tenants.create") ? (
            <Fold title="Add a company">
              <KeptForm
                action={`${api}/company-new`}
                className={`${CARD} max-w-xl`}
                comesBack
              >
                <CompanyFields />
                <button className={BUTTON} type="submit">
                  Add the company
                </button>
              </KeptForm>
            </Fold>
          ) : null}
          {page.data.length === 0 ? <p>No companies here.</p> : null}
          {page.count > MOST ? (
            <p>
              The first {MOST} of {page.count}. Search to find another one.
            </p>
          ) : null}
          <ul className="max-w-xl divide-y">
            {page.data.slice(0, MOST).map((company) => (
              <li className="space-y-2 py-4" key={company.id}>
                <h2 className="text-lg font-semibold break-words">
                  {company.company_name}
                </h2>
                <p className="break-words">
                  {company.activity}
                  {company.active ? "" : ". Not active"}
                </p>
                {can.has("tenancies.contacts.read") ? (
                  <a
                    className={LINK}
                    href={`${base}/companies/${encodeURIComponent(company.id)}`}
                  >
                    Contacts
                    <span className="sr-only"> of {company.company_name}</span>
                  </a>
                ) : null}
                {can.has("tenancies.tenants.update") ? (
                  <Fold title="Change it">
                    <KeptForm
                      action={`${api}/company-edit`}
                      className={CARD}
                      comesBack
                    >
                      <input name="record" type="hidden" value={company.id} />
                      <CompanyFields company={company} />
                      <button className={BUTTON} type="submit">
                        Save the company
                      </button>
                    </KeptForm>
                  </Fold>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </ReportFrame>
  );
}
