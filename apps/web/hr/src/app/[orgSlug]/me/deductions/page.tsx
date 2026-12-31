import type { MyDeductionPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata } from "next";
import { ConfirmDeductionForm } from "@/components/confirm-deduction-form";
import { DoneMessage } from "@/components/done-message";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { loadMyDeductions } from "@/lib/hr-my-deductions";
import { formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first } from "@/lib/page-query";

export const metadata: Metadata = {
  title: "My deductions",
};

export const dynamic = "force-dynamic";

interface MyDeductionsProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: QueryValue }>;
}

/**
 * The signed-in person's own deductions at `/<orgSlug>/me/deductions`, with a
 * button to confirm one. The API lists them without amounts.
 */
export default async function MyDeductionsPage({
  params,
  searchParams,
}: MyDeductionsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/deductions");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadMyDeductions(accessToken);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My deductions"
      />
      {first((await searchParams).done) === "confirmed" ? (
        <DoneMessage>Deduction confirmed.</DoneMessage>
      ) : null}
      {load.ok ? (
        <Deductions deductions={load.deductions} orgSlug={organisation.slug} />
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
  orgSlug,
}: {
  deductions: MyDeductionPublic[];
  orgSlug: string;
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
                <Confirm deduction={deduction} orgSlug={orgSlug} />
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
    </section>
  );
}

function Confirm({
  deduction,
  orgSlug,
}: {
  deduction: MyDeductionPublic;
  orgSlug: string;
}) {
  if (deduction.employee_confirmed_at) {
    return null;
  }
  // The API takes a confirmation only once HR has the signed paper.
  return deduction.authorisation_reference ? (
    <>
      <p>It is not taken from your pay until you confirm it.</p>
      <ConfirmDeductionForm
        deductionId={deduction.id}
        name={deduction.deduction_name}
        orgSlug={orgSlug}
      />
    </>
  ) : (
    <p>
      HR must record your signed authorisation first. Then you can confirm it
      here.
    </p>
  );
}
