import type { Metadata } from "next";
import { HubLinks } from "@/components/hub-links";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { REPORT_LINKS } from "@/lib/hr-screens";

export const metadata: Metadata = {
  title: "Reports",
};

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The reports hub at `/<orgSlug>/reports`. The slug is checked against the
 * person's own organisations first; each screen it links to decides access
 * itself.
 */
export default async function ReportsPage({ params }: Props) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "reports");
  if (!gate.ready) {
    return gate.page;
  }
  const { organisation, organisations } = gate;

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="HR reports"
      >
        <p className="text-muted-foreground text-sm">
          Review the live records behind staffing and leave reports. Use the
          register as the source rather than treating a dashboard summary as a
          complete export.
        </p>
      </MyScreenHeader>
      <HubLinks
        label="HR reports"
        links={REPORT_LINKS}
        orgSlug={organisation.slug}
      />
    </OrganisationPage>
  );
}
