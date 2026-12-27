import type { ParkingPermitPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { loadMyParking, PARKING_PAGE_SIZE } from "@/lib/hr-my-parking";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";
import type { ExpiryState } from "@/lib/parking-expiry";
import { expiryState, grenadaToday } from "@/lib/parking-expiry";

export const metadata: Metadata = {
  title: "My parking",
};

export const dynamic = "force-dynamic";

interface MyParkingProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ page?: string }>;
}

const EXPIRY: Record<
  ExpiryState,
  { label: string; variant: "solid-success" | "solid-warning" | "solid-light" }
> = {
  expired: { label: "Expired", variant: "solid-warning" },
  soon: { label: "Expires within 30 days", variant: "solid-warning" },
  current: { label: "Current", variant: "solid-success" },
  undated: { label: "No expiry date", variant: "solid-light" },
};

function pickPage(raw: string | undefined): number {
  const page = Number(raw);
  return Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1;
}

/**
 * The signed-in person's own parking applications at `/<orgSlug>/me/parking`
 * (read only): application status, vehicle insurance and decal validity.
 * Applying, signing and issuing a decal stay in the staff portal. The API route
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
  const { accessToken, organisation, organisations } = gate;
  const page = pickPage(query.page);
  const load = await loadMyParking(accessToken, page);

  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage account={gate.account}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My parking"
      />
      {load.ok ? (
        <Permits
          count={load.list.count}
          page={page}
          permits={load.list.data}
          slug={orgSlug}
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

function pageHref(slug: string, page: number): Route {
  return `/${slug}/me/parking?page=${page}` as Route;
}

function Permits({
  count,
  page,
  permits,
  slug,
}: {
  count: number;
  page: number;
  permits: ParkingPermitPublic[];
  slug: string;
}) {
  const today = grenadaToday();
  const pages = Math.max(1, Math.ceil(count / PARKING_PAGE_SIZE));
  return (
    <section aria-labelledby="parking-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="parking-heading">
        Applications
      </h2>
      <p className="text-muted-foreground text-sm">
        These are all your own parking applications, whichever organisation you
        are viewing. An expiry date alone does not confirm approval or access.
      </p>
      {permits.length === 0 ? (
        <p className="text-muted-foreground">No parking applications yet.</p>
      ) : (
        <ul
          aria-label="Parking applications"
          className="divide-border divide-y rounded-lg border"
        >
          {permits.map((permit) => (
            <li className="space-y-1 px-4 py-3 text-sm" key={permit.id}>
              <p className="font-medium">{permit.vehicle_registration_no}</p>
              <p>Application: {codeLabel(permit.status)}</p>
              <ExpiryLine
                date={permit.vehicle_insurance_expiry_date}
                label="Vehicle insurance"
                today={today}
              />
              {permit.issued_at ? (
                <ExpiryLine
                  date={permit.valid_to}
                  label={`Decal ${permit.decal_number ?? ""}`.trim()}
                  today={today}
                />
              ) : (
                <p>Decal not issued</p>
              )}
            </li>
          ))}
        </ul>
      )}
      <nav
        aria-label="Parking pages"
        className="flex flex-wrap items-center gap-4 text-sm"
      >
        {page > 1 ? (
          <Link
            className="inline-flex min-h-11 items-center underline underline-offset-4"
            href={pageHref(slug, page - 1)}
          >
            Previous page
          </Link>
        ) : null}
        <span>
          Page {page} of {pages}
        </span>
        {page < pages ? (
          <Link
            className="inline-flex min-h-11 items-center underline underline-offset-4"
            href={pageHref(slug, page + 1)}
          >
            Next page
          </Link>
        ) : null}
      </nav>
    </section>
  );
}

function ExpiryLine({
  date,
  label,
  today,
}: {
  date: string | null | undefined;
  label: string;
  today: string;
}) {
  const state = EXPIRY[expiryState(date, today)];
  return (
    <p className="flex flex-wrap items-center gap-2">
      <span>
        {label}: {date ? formatRecordDate(date) : "Not recorded"}
      </span>
      <Badge variant={state.variant}>{state.label}</Badge>
    </p>
  );
}
