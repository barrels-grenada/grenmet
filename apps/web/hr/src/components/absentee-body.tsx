import type {
  AbsenteeReportPublic,
  HrMeOrganisationPublic,
} from "@barrelsgd/api-client";
import { AbsenteeReportForm } from "@/components/absentee-report-form";
import { signingChoices } from "@/components/form-gate";
import { loadMyPermissionKeys, mayDoForOthers } from "@/lib/hr-access";

/**
 * The absentee report form with everything it asks the API for. Whoever may report
 * absences for everybody may name a colleague of their department as absent. A supervisor's
 * role does not include that, so they report only their own, as the API would answer.
 */
export async function absenteeBody({
  accessToken,
  account,
  department,
  organisation,
  report,
}: {
  accessToken: string;
  account: string;
  department: { id: string; name: string };
  organisation: HrMeOrganisationPublic;
  report?: AbsenteeReportPublic;
}) {
  const [{ coApprovers, signature }, access] = await Promise.all([
    signingChoices(accessToken, department.id, account),
    loadMyPermissionKeys(accessToken),
  ]);
  const reportsOthers = mayDoForOthers(access, "absentee.report.create");
  const colleagues =
    coApprovers.state === "ready" ? [...coApprovers.choices] : [];
  const about = report?.user_id ?? account;
  const other = about !== account;
  if (other && !colleagues.some(({ userId }) => userId === about)) {
    // Kept as it was, not turned into a report about somebody else.
    colleagues.unshift({ name: "The colleague named before", userId: about });
  }
  return (
    <AbsenteeReportForm
      account={account}
      coApprovers={coApprovers}
      departmentName={department.name}
      orgSlug={organisation.slug}
      people={other || reportsOthers ? colleagues : []}
      report={report}
      signature={signature}
    />
  );
}
