import type { Metadata } from "next";
import { HubLinks } from "@/components/hub-links";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { FORM_LINKS } from "@/lib/hr-screens";

export const metadata: Metadata = {
  title: "Forms",
};

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The forms hub at `/<orgSlug>/forms`. The slug is checked against the
 * person's own organisations first; each screen it links to decides access
 * itself.
 */
export default async function FormsPage({ params }: Props) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "forms");
  if (!gate.ready) {
    return gate.page;
  }
  const { organisation, organisations } = gate;

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="HR forms"
      >
        <p className="text-muted-foreground text-sm">
          Fill in a form, submit it and print the signed copy. These forms open
          in GMS Admin, which checks your access again.
        </p>
      </MyScreenHeader>
      <HubLinks
        label="HR forms"
        links={FORM_LINKS}
        orgSlug={organisation.slug}
      />
    </OrganisationPage>
  );
}
