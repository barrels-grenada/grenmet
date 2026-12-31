import type { ParkingPermitPublic } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { ParkingItem } from "@/components/parking-item";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyParking, PARKING_PAGE_SIZE } from "@/lib/hr-parking";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";
import { grenadaToday } from "@/lib/parking-expiry";
import { canChangeParking } from "@/lib/parking-shared";

export const metadata: Metadata = {
  title: "My parking",
};

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4";

const DONE: Record<string, string | undefined> = {
  draft: "Saved as a draft. It is not sent yet.",
  sent: "Your application was sent and is waiting for approval.",
};

interface MyParkingProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: QueryValue; page?: QueryValue }>;
}

/**
 * The signed-in person's own parking applications at `/<orgSlug>/me/parking`: status,
 * vehicle insurance and decal, with links to apply, finish and renew. The API route
 * has no organisation filter and returns only the caller's own applications.
 */
export default async function MyParkingPage({
  params,
  searchParams,
}: MyParkingProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "me/parking");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const page = pickPage(query.page);
  const [load, employment] = await Promise.all([
    loadMyParking(accessToken, page),
    loadMyEmployment(accessToken, organisation.id),
  ]);

  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage account={gate.account}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  const departmentId = employment.ok
    ? employment.employment.department_id
    : null;
  const done = DONE[first(query.done) ?? ""];
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My parking"
      >
        {departmentId ? (
          <Link
            className={LINK_CLASS}
            href={`/${organisation.slug}/me/parking/new` as Route}
          >
            Apply for parking
          </Link>
        ) : null}
      </MyScreenHeader>
      {done ? <DoneMessage>{done}</DoneMessage> : null}
      {load.ok ? (
        <Permits
          account={account}
          count={load.value.count}
          departmentId={departmentId}
          page={page}
          permits={load.value.data}
          slug={organisation.slug}
        />
      ) : (
        <p className="text-muted-foreground" role="alert">
          We could not load your parking applications just now. Refresh the page
          to try again.
        </p>
      )}
    </OrganisationPage>
  );
}

function Permits({
  account,
  count,
  departmentId,
  page,
  permits,
  slug,
}: {
  account: string;
  count: number;
  departmentId: string | null | undefined;
  page: number;
  permits: ParkingPermitPublic[];
  slug: string;
}) {
  const today = grenadaToday();
  const path = `/${slug}/me/parking`;
  return (
    <section aria-labelledby="parking-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="parking-heading">
        Applications
      </h2>
      <p className="text-muted-foreground text-sm">
        These are all your own parking applications, whichever organisation you
        are viewing. An expiry date alone does not confirm approval or access.
      </p>
      {count === 0 ? (
        <p className="text-muted-foreground">No parking applications yet.</p>
      ) : null}
      {permits.length > 0 ? (
        <ul
          aria-label="Parking applications"
          className="divide-border divide-y rounded-lg border"
        >
          {permits.map((permit) => (
            <ParkingItem
              key={permit.id}
              orgSlug={slug}
              permit={permit}
              today={today}
            >
              <div className="flex flex-wrap gap-x-6">
                {canChangeParking(permit, account, departmentId) ? (
                  <Link
                    aria-label={`Finish and send the application for ${permit.vehicle_registration_no}`}
                    className={LINK_CLASS}
                    href={`${path}/${permit.id}` as Route}
                  >
                    Finish and send
                  </Link>
                ) : null}
                {departmentId &&
                permit.user_id === account &&
                permit.status === "APPROVED" ? (
                  <Link
                    aria-label={`Renew the permit for ${permit.vehicle_registration_no}`}
                    className={LINK_CLASS}
                    href={hrefWith(`${path}/new`, { renew: permit.id })}
                  >
                    Renew
                  </Link>
                ) : null}
              </div>
            </ParkingItem>
          ))}
        </ul>
      ) : null}
      <PageLinks
        hrefFor={(next) => hrefWith(path, { page: String(next) })}
        label="Parking pages"
        page={page}
        pages={Math.ceil(count / PARKING_PAGE_SIZE)}
      />
    </section>
  );
}
