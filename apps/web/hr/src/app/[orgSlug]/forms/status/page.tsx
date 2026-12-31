import type { Metadata } from "next";
import { FiledForms, FiledFormsLinks } from "@/components/filed-forms";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { statusLine } from "@/lib/filed-form-lines";
import { loadStatusReports } from "@/lib/hr-filed-forms";
import type { QueryValue } from "@/lib/page-query";
import { pickPage } from "@/lib/page-query";

export const metadata: Metadata = { title: "Daily status reports" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: QueryValue; page?: QueryValue }>;
}

/**
 * Daily status reports at `/<orgSlug>/forms/status`: the person's own, and those of
 * departments whose reports they may read. The API decides which.
 */
export default async function StatusListPage({ params, searchParams }: Props) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "forms/status");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const page = pickPage(query.page);
  const load = await loadStatusReports(accessToken, organisation.id, page);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Daily status reports"
      >
        <FiledFormsLinks kind="status" orgSlug={organisation.slug} />
      </MyScreenHeader>
      <FiledForms
        done={query.done}
        kind="status"
        load={
          load.ok
            ? {
                ok: true,
                value: {
                  count: load.value.count,
                  forms: load.value.data.map((report) =>
                    statusLine(report, account)
                  ),
                },
              }
            : load
        }
        orgSlug={organisation.slug}
        page={page}
      />
    </OrganisationPage>
  );
}
