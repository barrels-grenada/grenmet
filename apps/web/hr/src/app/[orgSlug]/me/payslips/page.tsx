import type { PayslipPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { loadMyPayslips } from "@/lib/hr-my-payslips";
import { formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "My payslips",
};

export const dynamic = "force-dynamic";

interface MyPayslipsProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The signed-in person's own issued payslips at `/<orgSlug>/me/payslips`
 * (read only). The API has no organisation filter, so this lists the person's
 * payslips from every organisation. Payslips need a two-step verified session; without one the page
 * says so instead of showing an empty list. Downloads stay in the portal for
 * now, where the verification step lives.
 */
export default async function MyPayslipsPage({ params }: MyPayslipsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/payslips");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadMyPayslips(accessToken);

  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My payslips"
      />
      {load.ok ? <Payslips payslips={load.list.data} /> : null}
      {!load.ok && load.reason === "step-up" ? (
        <p className="text-muted-foreground" role="alert">
          Payslips need two-step verification. Sign out, then sign in again with
          your authenticator app or a recovery code.
        </p>
      ) : null}
      {!load.ok && load.reason === "unavailable" ? (
        <p className="text-muted-foreground" role="alert">
          We could not load your payslips just now. Refresh the page to try
          again.
        </p>
      ) : null}
    </OrganisationPage>
  );
}

function money(minor: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency,
    }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

function Payslips({ payslips }: { payslips: PayslipPublic[] }) {
  return (
    <section aria-labelledby="payslips-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="payslips-heading">
        Issued payslips
      </h2>
      {payslips.length === 0 ? (
        <p className="text-muted-foreground">
          No payslips have been issued to you yet.
        </p>
      ) : (
        <ul
          aria-label="Payslips"
          className="divide-border divide-y rounded-lg border"
        >
          {payslips.map((slip) => (
            <li
              className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
              key={slip.id}
            >
              <p className="font-medium">
                {formatRecordDate(slip.period_start)} to{" "}
                {formatRecordDate(slip.period_end)}
              </p>
              <p>Net pay {money(slip.net_minor, slip.currency)}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
