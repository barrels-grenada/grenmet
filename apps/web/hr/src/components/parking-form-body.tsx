import type {
  HrMeOrganisationPublic,
  ParkingPermitPublic,
} from "@barrelsgd/api-client";
import { coApproverChoices } from "@/components/leave-form-body";
import { ParkingForm } from "@/components/parking-forms";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import type { EmploymentLoad } from "@/lib/hr-me-employment";
import { loadMySignature } from "@/lib/hr-my-signature";
import type { ParkingValues } from "@/lib/parking-shared";
import { signatureChoice } from "@/lib/signature-choice";

/** The parking form with everything it asks the API for, or why it cannot be shown. */
export async function parkingFormBody({
  accessToken,
  account,
  employment,
  initial,
  organisation,
  permit,
}: {
  accessToken: string;
  account: string;
  employment: EmploymentLoad;
  initial: ParkingValues;
  organisation: HrMeOrganisationPublic;
  permit?: ParkingPermitPublic;
}) {
  if (!employment.ok && employment.reason === "unavailable") {
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load your employment record just now. Refresh the page to
        try again.
      </p>
    );
  }
  if (!(employment.ok && employment.employment.department_id)) {
    return (
      <p className="text-muted-foreground">
        You have no current employment with a department in this organisation,
        so you cannot apply for parking here.
      </p>
    );
  }
  const [signature, coApprovers] = await Promise.all([
    loadMySignature(accessToken),
    loadCoApproverChoices(
      accessToken,
      employment.employment.department_id,
      account
    ),
  ]);
  return (
    <ParkingForm
      coApprovers={coApproverChoices(coApprovers)}
      departmentName={employment.employment.department_name}
      initial={initial}
      orgSlug={organisation.slug}
      permit={permit}
      signature={signatureChoice(signature)}
    />
  );
}
