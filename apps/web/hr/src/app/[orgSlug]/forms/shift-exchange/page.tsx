import type { Metadata } from "next";
import { FiledForms, FiledFormsLinks } from "@/components/filed-forms";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { loadColleagueNames } from "@/lib/colleague-names";
import { exchangeLine } from "@/lib/filed-form-lines";
import { loadMyExchanges } from "@/lib/hr-filed-forms";
import type { QueryValue } from "@/lib/page-query";
import { pickPage } from "@/lib/page-query";

export const metadata: Metadata = { title: "My shift exchanges" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: QueryValue; page?: QueryValue }>;
}

/**
 * Exchanges that the signed-in person asked for, or was asked for, at
 * `/<orgSlug>/forms/shift-exchange`. A request to them is answered under Approvals.
 */
export default async function ExchangeListPage({
  params,
  searchParams,
}: Props) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "forms/shift-exchange");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const page = pickPage(query.page);
  const [load, names] = await Promise.all([
    loadMyExchanges(accessToken, organisation.id, page),
    loadColleagueNames(accessToken, organisation.id, account),
  ]);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My shift exchanges"
      >
        <FiledFormsLinks kind="shift-exchange" orgSlug={organisation.slug} />
      </MyScreenHeader>
      <FiledForms
        done={query.done}
        kind="shift-exchange"
        load={
          load.ok
            ? {
                ok: true,
                value: {
                  count: load.value.count,
                  forms: load.value.data.map((exchange) =>
                    exchangeLine(exchange, account, names)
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
