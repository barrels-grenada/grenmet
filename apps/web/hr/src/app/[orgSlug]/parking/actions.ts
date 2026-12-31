"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isDay } from "@/lib/grenada-week";
import { findParking, issueDecal } from "@/lib/hr-parking";
import { loadRosterDepartments } from "@/lib/hr-roster";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { hrefWith, isUuid } from "@/lib/page-query";
import type { DecalFormState, DecalValues } from "@/lib/parking-shared";
import { DECAL_MAX, RECIPIENT_MAX, waitsForDecal } from "@/lib/parking-shared";

const NO_ACCESS = "You cannot give out decals in this organisation.";
const TRY_AGAIN = "We could not record this decal just now. Try again.";
const CHANGED =
  "This application does not wait for a decal any more. Refresh the page to see it.";

function problemWith(values: DecalValues): string | null {
  if (!values.decal) {
    return "Enter the number on the decal.";
  }
  if (
    values.decal.length > DECAL_MAX ||
    values.recipient.length > RECIPIENT_MAX
  ) {
    return "One of the fields is too long.";
  }
  if (!(isDay(values.from) && isDay(values.to))) {
    return "Enter the first and last day the decal is valid.";
  }
  return values.to < values.from
    ? "The last day is before the first day. Check both dates."
    : null;
}

/**
 * Record the decal that was given out for an approved application. The department must
 * be one of this organisation, and the application one of that department; the API
 * decides who may do it.
 */
export async function issueDecalAction(
  _previous: DecalFormState,
  data: FormData
): Promise<DecalFormState> {
  const values: DecalValues = {
    decal: formText(data, "decal"),
    from: formText(data, "valid_from"),
    recipient: formText(data, "recipient"),
    to: formText(data, "valid_to"),
  };
  const refuse = (message: string) => ({ ...refused(message), values });
  const opened = await openAction(
    formText(data, "org_slug"),
    "parking",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return { ...opened.state, values };
  }
  const { accessToken, organisation } = opened;
  const problem = problemWith(values);
  if (problem) {
    return refuse(problem);
  }
  const permitId = formText(data, "permit_id");
  const departmentId = formText(data, "department_id");
  const departments = await loadRosterDepartments(accessToken, organisation.id);
  if (!departments.ok) {
    return refuse(departments.reason === "unavailable" ? TRY_AGAIN : NO_ACCESS);
  }
  if (
    !(
      isUuid(permitId) &&
      departments.value.some((item) => item.id === departmentId)
    )
  ) {
    return refuse(NO_ACCESS);
  }
  const load = await findParking(accessToken, permitId, departmentId);
  if (!load.ok) {
    return refuse(load.reason === "unavailable" ? TRY_AGAIN : NO_ACCESS);
  }
  if (!(load.value && waitsForDecal(load.value))) {
    return refuse(CHANGED);
  }
  const outcome = await issueDecal(accessToken, permitId, {
    decal_number: values.decal,
    received_by: values.recipient || null,
    valid_from: values.from,
    valid_to: values.to,
  });
  if (!outcome.ok) {
    return refuse(writeFailureMessage(outcome, "decal"));
  }
  const path = `/${organisation.slug}/parking`;
  revalidatePath(path);
  return redirect(
    hrefWith(path, {
      department: departmentId,
      done: "issued",
      page: formText(data, "page"),
    })
  );
}
