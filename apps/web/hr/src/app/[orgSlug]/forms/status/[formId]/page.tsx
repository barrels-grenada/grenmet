import type { Metadata } from "next";
import type { ReactNode } from "react";
import type { StatusQuery } from "@/components/daily-status-body";
import { dailyStatusBody } from "@/components/daily-status-body";
import { CannotChange, filingDepartment } from "@/components/form-gate";
import { DeleteDraftForm, FormReturned } from "@/components/form-parts";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { canChangeForm, FILED_KINDS } from "@/lib/filed-form-shared";
import { loadStatusReport } from "@/lib/hr-filed-forms";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { isUuid } from "@/lib/page-query";

export const metadata: Metadata = { title: "Finish daily status report" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ formId: string; orgSlug: string }>;
  searchParams: Promise<StatusQuery>;
}

const WORDS = FILED_KINDS.status;

/**
 * Finish an own daily status report that was never sent or came back, at
 * `/<orgSlug>/forms/status/<formId>`. Nobody else's can be opened here.
 */
export default async function ChangeStatusPage({
  params,
  searchParams,
}: Props) {
  const { formId, orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, `forms/status/${formId}`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const [load, employment] = await Promise.all([
    isUuid(formId) ? loadStatusReport(accessToken, formId) : null,
    loadMyEmployment(accessToken, organisation.id),
  ]);
  const department = filingDepartment(employment, WORDS.a);
  const found = load?.ok ? load.value : null;
  const form =
    found?.report.submitted_by_user_id === account &&
    canChangeForm(found.report.status)
      ? found.report
      : null;
  let body: ReactNode;
  if (!form) {
    body = (
      <CannotChange
        failed={load !== null && !load.ok && load.reason === "unavailable"}
        moved={false}
        noun={WORDS.noun}
      />
    );
  } else if ("problem" in department) {
    body = department.problem;
  } else if (form.department_id === department.id) {
    body = (
      <>
        <FormReturned
          noun={WORDS.noun}
          reason={form.returned_reason}
          status={form.status}
        />
        {
          await dailyStatusBody({
            accessToken,
            account,
            department,
            orgSlug: organisation.slug,
            query: await searchParams,
            saved: found ?? undefined,
          })
        }
      </>
    );
  } else {
    body = <CannotChange failed={false} moved noun={WORDS.noun} />;
  }
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Finish daily status report"
      >
        <BackLink href={`/${organisation.slug}/forms/status`}>
          Back to daily status reports
        </BackLink>
      </MyScreenHeader>
      {body}
      {form?.status === "DRAFT" ? (
        <DeleteDraftForm
          formId={form.id}
          kind="status"
          orgSlug={organisation.slug}
        />
      ) : null}
    </OrganisationPage>
  );
}
