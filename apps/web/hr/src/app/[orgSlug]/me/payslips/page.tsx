import type { PayslipPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { loadMyPayslips } from "@/lib/hr-my-payslips";
import { formatMinorAmount, formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "My payslips",
};

export const dynamic = "force-dynamic";

interface MyPayslipsProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The signed-in person's own payslips at `/<orgSlug>/me/payslips`. The API
 * needs a two-step-verified session; without one the page explains what to do
 * and shows no amounts.
 */
export default async function MyPayslipsPage({ params }: MyPayslipsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/payslips");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadMyPayslips(accessToken);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My payslips"
      />
      {load.ok ? (
        <Payslips orgSlug={organisation.slug} payslips={load.list.data} />
      ) : (
        <Unavailable notGranted={load.reason === "not-granted"} />
      )}
    </OrganisationPage>
  );
}

function Unavailable({ notGranted }: { notGranted: boolean }) {
  if (notGranted) {
    return (
      <section aria-labelledby="no-payslips-heading" className="space-y-2">
        <h2 className="text-lg font-semibold" id="no-payslips-heading">
          Payslips are not available to this sign-in
        </h2>
        <p className="text-muted-foreground">
          Payslips need an account with two-step verification set up and a
          sign-in that passed it. Set it up in your Barrels account security,
          sign out of Barrels HR and sign in again. If you already did, ask HR
          whether payslips are switched on for you.
        </p>
      </section>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load your payslips just now. Refresh the page to try again.
    </p>
  );
}

function Payslips({
  orgSlug,
  payslips,
}: {
  orgSlug: string;
  payslips: PayslipPublic[];
}) {
  return (
    <section aria-labelledby="payslips-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="payslips-heading">
        Issued payslips
      </h2>
      <p className="text-muted-foreground text-sm">
        These are all your own payslips, whichever organisation you are viewing.
      </p>
      {payslips.length === 0 ? (
        <p className="text-muted-foreground">No payslips yet.</p>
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
              <div className="space-y-0.5">
                <p className="font-medium">
                  {formatRecordDate(slip.period_start)} to{" "}
                  {formatRecordDate(slip.period_end)}
                </p>
                <p className="text-muted-foreground">
                  Net pay {formatMinorAmount(slip.net_minor, slip.currency)}
                </p>
              </div>
              {/* A plain link to a route handler: a PDF download, not a page. */}
              <a
                aria-label={`Download payslip for ${formatRecordDate(slip.period_start)} to ${formatRecordDate(slip.period_end)}`}
                className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                href={`/${orgSlug}/me/payslips/${slip.id}/pdf`}
              >
                Download PDF
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
