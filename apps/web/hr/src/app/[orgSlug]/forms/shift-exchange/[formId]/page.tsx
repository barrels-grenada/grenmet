import type { Metadata } from "next";
import type { ReactNode } from "react";
import { exchangeBody } from "@/components/exchange-body";
import { CannotChange, filingDepartment } from "@/components/form-gate";
import { DeleteDraftForm, FormReturned } from "@/components/form-parts";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { canChangeForm, FILED_KINDS } from "@/lib/filed-form-shared";
import { findExchange } from "@/lib/hr-filed-forms";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { isUuid } from "@/lib/page-query";

export const metadata: Metadata = { title: "Finish shift exchange" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ formId: string; orgSlug: string }>;
}

const WORDS = FILED_KINDS["shift-exchange"];

/**
 * Finish an own shift exchange that was never sent or came back, at
 * `/<orgSlug>/forms/shift-exchange/<formId>`. Nobody else's can be opened here.
 */
export default async function ChangeExchangePage({ params }: Props) {
  const { formId, orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, `forms/shift-exchange/${formId}`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const [load, employment] = await Promise.all([
    isUuid(formId) ? findExchange(accessToken, organisation.id, formId) : null,
    loadMyEmployment(accessToken, organisation.id),
  ]);
  const department = filingDepartment(employment, WORDS.a);
  const found = load?.ok ? load.value : null;
  const form =
    found?.requesting_user_id === account && canChangeForm(found.status)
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
          await exchangeBody({
            accessToken,
            account,
            department,
            exchange: form,
            orgSlug: organisation.slug,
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
        title="Finish shift exchange"
      >
        <BackLink href={`/${organisation.slug}/forms/shift-exchange`}>
          Back to my shift exchanges
        </BackLink>
      </MyScreenHeader>
      {body}
      {form?.status === "DRAFT" ? (
        <DeleteDraftForm
          formId={form.id}
          kind="shift-exchange"
          orgSlug={organisation.slug}
        />
      ) : null}
    </OrganisationPage>
  );
}
