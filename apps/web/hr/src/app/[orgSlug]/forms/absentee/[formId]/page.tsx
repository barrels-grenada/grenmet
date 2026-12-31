import type { Metadata } from "next";
import type { ReactNode } from "react";
import { absenteeBody } from "@/components/absentee-body";
import { CannotChange, filingDepartment } from "@/components/form-gate";
import { DeleteDraftForm, FormReturned } from "@/components/form-parts";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { canChangeForm, FILED_KINDS } from "@/lib/filed-form-shared";
import { findAbsence } from "@/lib/hr-filed-forms";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { isUuid } from "@/lib/page-query";

export const metadata: Metadata = { title: "Finish absentee report" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ formId: string; orgSlug: string }>;
}

const WORDS = FILED_KINDS.absentee;

/**
 * Finish an own absentee report that was never sent or came back, at
 * `/<orgSlug>/forms/absentee/<formId>`. Nobody else's can be opened here.
 */
export default async function ChangeAbsenteePage({ params }: Props) {
  const { formId, orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, `forms/absentee/${formId}`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const [load, employment] = await Promise.all([
    isUuid(formId) ? findAbsence(accessToken, organisation.id, formId) : null,
    loadMyEmployment(accessToken, organisation.id),
  ]);
  const department = filingDepartment(employment, WORDS.a);
  const found = load?.ok ? load.value : null;
  const form =
    found?.submitted_by_user_id === account && canChangeForm(found.status)
      ? found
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
          await absenteeBody({
            accessToken,
            account,
            department,
            organisation,
            report: form,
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
        title="Finish absentee report"
      >
        <BackLink href={`/${organisation.slug}/forms/absentee`}>
          Back to my absentee reports
        </BackLink>
      </MyScreenHeader>
      {body}
      {form?.status === "DRAFT" ? (
        <DeleteDraftForm
          formId={form.id}
          kind="absentee"
          orgSlug={organisation.slug}
        />
      ) : null}
    </OrganisationPage>
  );
}
