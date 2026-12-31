import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { parkingFormBody } from "@/components/parking-form-body";
import { BackLink } from "@/components/setup-screen";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { findParking, loadMyPhone } from "@/lib/hr-parking";
import type { QueryValue } from "@/lib/page-query";
import { first, isUuid } from "@/lib/page-query";
import type { ParkingValues } from "@/lib/parking-shared";
import { parkingValues } from "@/lib/parking-shared";

export const metadata: Metadata = { title: "Apply for parking" };

export const dynamic = "force-dynamic";

interface NewParkingProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ renew?: QueryValue }>;
}

/** The earlier application that is renewed, as the values of a new one. */
async function renewalOf(
  accessToken: string,
  permitId: string,
  account: string
): Promise<ParkingValues | null> {
  const load = await findParking(accessToken, permitId);
  return load.ok && load.value?.user_id === account
    ? { ...parkingValues(load.value), action: "ANNUAL_RENEWAL", other: "" }
    : null;
}

/**
 * A new parking application at `/<orgSlug>/me/parking/new`. `?renew=<id>` fills in the
 * vehicle of an own earlier one; each renewal or replacement is an application of its
 * own.
 */
export default async function NewParkingPage({
  params,
  searchParams,
}: NewParkingProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/parking/new");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const renew = first((await searchParams).renew) ?? "";
  const [employment, earlier] = await Promise.all([
    loadMyEmployment(accessToken, organisation.id),
    isUuid(renew) ? renewalOf(accessToken, renew, account) : null,
  ]);
  const initial = earlier ?? {
    action: "NEW_PERMIT",
    company: organisation.name,
    insuranceExpiry: "",
    insuranceIssue: "",
    other: "",
    phone: await loadMyPhone(accessToken),
    registration: "",
  };
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={earlier ? "Renew a parking permit" : "Apply for parking"}
      >
        <BackLink href={`/${organisation.slug}/me/parking`}>
          Back to my parking
        </BackLink>
      </MyScreenHeader>
      {earlier ? (
        <p className="max-w-md text-sm">
          The details come from your earlier application. Check them, above all
          the insurance dates.
        </p>
      ) : null}
      {
        await parkingFormBody({
          accessToken,
          account,
          employment,
          initial,
          organisation,
        })
      }
    </OrganisationPage>
  );
}
