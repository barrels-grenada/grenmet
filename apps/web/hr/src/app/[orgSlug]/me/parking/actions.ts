"use server";

import type {
  ParkingPermitCreate,
  ParkingPermitPublic,
} from "@barrelsgd/api-client";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { FormWords } from "@/lib/form-save";
import { ownDepartment, readSigning, saveForm } from "@/lib/form-save";
import { isDay } from "@/lib/grenada-week";
import {
  createParking,
  findParking,
  submitParking,
  updateParking,
} from "@/lib/hr-parking";
import { formText, openAction, refused } from "@/lib/organisation-action";
import type { ParkingFormState, ParkingValues } from "@/lib/parking-shared";
import {
  COMPANY_MAX,
  canChangeParking,
  OTHER_MAX,
  PHONE_MAX,
  pickParkingAction,
  REGISTRATION_MAX,
} from "@/lib/parking-shared";

const NO_ACCESS = "You cannot apply for parking in this organisation.";
const TRY_AGAIN = "We could not save your application just now. Try again.";
const CHANGED =
  "This application was changed or sent since this page was opened. Open My parking to see it.";
const WORDS: FormWords = {
  a: "an application",
  list: "My parking",
  noun: "application",
};

function readValues(data: FormData): ParkingValues {
  return {
    action: formText(data, "action"),
    company: formText(data, "company"),
    insuranceExpiry: formText(data, "insurance_expiry"),
    insuranceIssue: formText(data, "insurance_issue"),
    other: formText(data, "other"),
    phone: formText(data, "phone"),
    registration: formText(data, "registration"),
  };
}

function problemWith(values: ParkingValues, sending: boolean): string | null {
  if (!values.registration) {
    return "Enter the registration number of the vehicle.";
  }
  if (
    values.registration.length > REGISTRATION_MAX ||
    values.company.length > COMPANY_MAX ||
    values.phone.length > PHONE_MAX ||
    values.other.length > OTHER_MAX
  ) {
    return "One of the fields is too long.";
  }
  if (
    [values.insuranceIssue, values.insuranceExpiry].some(
      (day) => day && !isDay(day)
    )
  ) {
    return "Check the insurance dates.";
  }
  if (
    values.insuranceIssue &&
    values.insuranceExpiry &&
    values.insuranceExpiry < values.insuranceIssue
  ) {
    return "The insurance expires before it was issued. Check both dates.";
  }
  return sending && values.action === "OTHER" && !values.other
    ? "Say what you are asking for, because you chose Other."
    : null;
}

/**
 * The application that the form changes, read again now: null for a new one, or why it
 * cannot be changed. `shown_at` is the last change the page showed, so an old tab does
 * not write over a newer one.
 */
async function applicationToChange(
  accessToken: string,
  data: FormData,
  userId: string,
  departmentId: string
): Promise<ParkingPermitPublic | null | string> {
  const id = formText(data, "permit_id");
  if (!id) {
    return null;
  }
  const load = await findParking(accessToken, id);
  if (!load.ok) {
    return load.reason === "unavailable" ? TRY_AGAIN : NO_ACCESS;
  }
  return load.value &&
    canChangeParking(load.value, userId, departmentId) &&
    load.value.updated_at === formText(data, "shown_at")
    ? load.value
    : CHANGED;
}

/**
 * Save an own parking application as a draft, or sign and send it; `intent` is the
 * button. The person and the department come from the session and the employment read
 * here, never from the form. The API decides everything else.
 */
export async function saveParkingAction(
  _previous: ParkingFormState,
  data: FormData
): Promise<ParkingFormState> {
  const values = readValues(data);
  const refuse = (message: string) => ({ ...refused(message), values });
  const opened = await openAction(
    formText(data, "org_slug"),
    "me/parking",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return { ...opened.state, values };
  }
  const { accessToken, organisation, userId } = opened;
  const sending = data.get("intent") !== "draft";
  const action = pickParkingAction(values.action);
  if (!action) {
    return refuse("Choose what you are asking for.");
  }
  const problem = problemWith(values, sending);
  if (problem) {
    return refuse(problem);
  }
  const signing = sending ? readSigning(data, userId, WORDS) : null;
  if (signing && !signing.ok) {
    return refuse(signing.message);
  }
  const department = await ownDepartment(accessToken, organisation.id, WORDS);
  if (!department.ok) {
    return refuse(department.message);
  }
  const departmentId = department.value;
  const existing = await applicationToChange(
    accessToken,
    data,
    userId,
    departmentId
  );
  if (typeof existing === "string") {
    return refuse(existing);
  }
  const body: ParkingPermitCreate = {
    action_other_detail: action === "OTHER" ? values.other || null : null,
    action_requested: action,
    company_name: values.company || null,
    department_id: departmentId,
    phone: values.phone || null,
    user_id: userId,
    vehicle_insurance_expiry_date: values.insuranceExpiry || null,
    vehicle_insurance_issue_date: values.insuranceIssue || null,
    vehicle_registration_no: values.registration,
  };
  const id = existing?.id ?? "";
  const failure = await saveForm({
    body,
    exists: existing !== null,
    signed: signing?.value ?? null,
    words: WORDS,
    writes: {
      create: (values) => createParking(accessToken, values),
      submit: (values) => submitParking(accessToken, id, values),
      update: (values) =>
        updateParking(accessToken, id, {
          ...values,
          fee_amount: existing?.fee_amount,
        }),
    },
  });
  const path = `/${organisation.slug}/me/parking`;
  // Also after a refusal: the change may be saved although it was not sent.
  revalidatePath(path, "layout");
  if (failure) {
    return refuse(failure);
  }
  return redirect(`${path}?done=${sending ? "sent" : "draft"}` as Route);
}
