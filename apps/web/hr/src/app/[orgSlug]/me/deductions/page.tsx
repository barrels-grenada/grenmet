import type { MyDeductionPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadMyDeductions } from "@/lib/hr-my-deductions";
import { formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "My deductions",
};

export const dynamic = "force-dynamic";

interface MyDeductionsProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The signed-in person's own deductions at `/<orgSlug>/me/deductions`, read
 * only. The API lists them without amounts. Confirming one stays in the staff
 * portal until its screen moves.
 */
export default async function MyDeductionsPage({ params }: MyDeductionsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/deductions");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadMyDeductions(accessToken);
  const portal = portalHref(env.GAA_ADMIN_APP_URL, "/hr/payroll");

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My deductions"
      />
      {load.ok ? (
        <Deductions deductions={load.deductions} portal={portal} />
      ) : (
        <Unavailable notGranted={load.reason === "not-granted"} />
      )}
    </OrganisationPage>
  );
}

function Unavailable({ notGranted }: { notGranted: boolean }) {
  if (notGranted) {
    return (
      <section aria-labelledby="no-deductions-heading" className="space-y-2">
        <h2 className="text-lg font-semibold" id="no-deductions-heading">
          Deductions are not available to you
        </h2>
        <p className="text-muted-foreground">
          Ask HR whether payroll records are switched on for you.
        </p>
      </section>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load your deductions just now. Refresh the page to try again.
    </p>
  );
}

function Deductions({
  deductions,
  portal,
}: {
  deductions: MyDeductionPublic[];
  portal: string | undefined;
}) {
  return (
    <section aria-labelledby="deductions-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="deductions-heading">
        Deductions set up for you
      </h2>
      <p className="text-muted-foreground text-sm">
        These are all your own deductions, whichever organisation you are
        viewing.
      </p>
      {deductions.length === 0 ? (
        <p className="text-muted-foreground">No deductions set up for you.</p>
      ) : (
        <ul
          aria-label="Deductions"
          className="divide-border divide-y rounded-lg border"
        >
          {deductions.map((deduction) => (
            <li
              className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
              key={deduction.id}
            >
              <div className="space-y-0.5">
                <p className="font-medium">{deduction.deduction_name}</p>
                <p className="text-muted-foreground">
                  From {formatRecordDate(deduction.effective_from)}
                  {deduction.effective_to
                    ? ` to ${formatRecordDate(deduction.effective_to)}`
                    : ""}
                </p>
              </div>
              {deduction.employee_confirmed_at ? (
                <Badge variant="light-success">Confirmed</Badge>
              ) : (
                <Badge variant="solid-warning">Not confirmed yet</Badge>
              )}
            </li>
          ))}
        </ul>
      )}
      {portal ? (
        <a
          className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
          href={portal}
        >
          Confirm a deduction in the staff portal
        </a>
      ) : null}
    </section>
  );
}
