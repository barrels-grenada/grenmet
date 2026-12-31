import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { parkingFormBody } from "@/components/parking-form-body";
import { BackLink } from "@/components/setup-screen";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { findParking } from "@/lib/hr-parking";
import { canChangeParking, parkingValues } from "@/lib/parking-shared";

export const metadata: Metadata = { title: "Finish parking application" };

export const dynamic = "force-dynamic";

/**
 * Finish an own application that was never sent or came back, at
 * `/<orgSlug>/me/parking/<permitId>`. It comes from the person's own list, so nobody
 * else's can be opened.
 */
export default async function ChangeParkingPage({
  params,
}: {
  params: Promise<{ orgSlug: string; permitId: string }>;
}) {
  const { orgSlug, permitId } = await params;
  const gate = await openMyScreen(orgSlug, `me/parking/${permitId}`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const [load, employment] = await Promise.all([
    findParking(accessToken, permitId),
    loadMyEmployment(accessToken, organisation.id),
  ]);
  const failed =
    (!load.ok && load.reason === "unavailable") ||
    (!employment.ok && employment.reason === "unavailable");
  const permit =
    load.ok &&
    load.value &&
    employment.ok &&
    canChangeParking(load.value, account, employment.employment.department_id)
      ? load.value
      : null;
  let body = (
    <p className="text-muted-foreground">
      This application cannot be changed here. It may have been sent already.
    </p>
  );
  if (permit) {
    body = (
      <>
        <p className="max-w-md text-sm wrap-anywhere">
          {permit.status === "RETURNED"
            ? `This application came back to you${
                permit.returned_reason ? `: ${permit.returned_reason}` : "."
              }`
            : "This application was saved but never sent."}
        </p>
        {
          await parkingFormBody({
            accessToken,
            account,
            employment,
            initial: parkingValues(permit),
            organisation,
            permit,
          })
        }
      </>
    );
  } else if (failed) {
    body = (
      <p className="text-muted-foreground" role="alert">
        We could not load this application just now. Refresh the page to try
        again.
      </p>
    );
  }
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Finish parking application"
      >
        <BackLink href={`/${organisation.slug}/me/parking`}>
          Back to my parking
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
