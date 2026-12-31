import type { Metadata } from "next";
import { FiledForms, FiledFormsLinks } from "@/components/filed-forms";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { loadColleagueNames } from "@/lib/colleague-names";
import { absenceLine } from "@/lib/filed-form-lines";
import { loadMyAbsences } from "@/lib/hr-filed-forms";
import type { QueryValue } from "@/lib/page-query";
import { pickPage } from "@/lib/page-query";

export const metadata: Metadata = { title: "My absentee reports" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: QueryValue; page?: QueryValue }>;
}

/**
 * Absences of the signed-in person, and those they reported for a colleague, at
 * `/<orgSlug>/forms/absentee`. The API gives nobody else's.
 */
export default async function AbsenteeListPage({
  params,
  searchParams,
}: Props) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "forms/absentee");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const page = pickPage(query.page);
  const [load, names] = await Promise.all([
    loadMyAbsences(accessToken, organisation.id, page),
    loadColleagueNames(accessToken, organisation.id, account),
  ]);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My absentee reports"
      >
        <FiledFormsLinks kind="absentee" orgSlug={organisation.slug} />
      </MyScreenHeader>
      <FiledForms
        done={query.done}
        kind="absentee"
        load={
          load.ok
            ? {
                ok: true,
                value: {
                  count: load.value.count,
                  forms: load.value.data.map((report) =>
                    absenceLine(report, account, names)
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
