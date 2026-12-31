import type { ParkingAction, ParkingPermitPublic } from "@barrelsgd/api-client";
import type { SetupFormState } from "@/lib/setup-form-state";

/** What an application can ask for, in the words of the paper form. */
export const PARKING_ACTIONS = [
  { label: "New permit", value: "NEW_PERMIT" },
  { label: "Annual renewal", value: "ANNUAL_RENEWAL" },
  { label: "Replacement (lost or stolen)", value: "REPLACEMENT_LOST_STOLEN" },
  { label: "Information change", value: "INFORMATION_CHANGE" },
  { label: "Other", value: "OTHER" },
] as const satisfies { label: string; value: ParkingAction }[];

export function pickParkingAction(value: string): ParkingAction | undefined {
  return PARKING_ACTIONS.find((item) => item.value === value)?.value;
}

export function parkingActionLabel(value: ParkingAction): string {
  return PARKING_ACTIONS.find((item) => item.value === value)?.label ?? value;
}

/**
 * The conditions of the paper form (`RULES` in `hr/parking/pdf.py`), word for word:
 * the person signs them. `tests/hr/test_parking_conditions.py` compares the two.
 */
export const PARKING_CONDITIONS = [
  "A $40.00 fee is charged for each vehicle decal for one year, or any part thereof.",
  "The Decal MUST be affixed to the left side of the vehicle’s windscreen, above the Licence Disc.",
  "Any changes in the authorized vehicle or driver operating it under this permit shall be made by contacting the Airport Security Office.",
  "Lost or Stolen decals must be reported immediately.",
  "The applicant and permitee operating under this permit agree to indemnify and save forever harmless the Grenada Airports Authority, its Agents and employees from any and all loss, claim, damages, injury or death arising directly or indirectly out of the issuance of this decal or its use by any person.",
  "Any vehicle parked in an unauthorized area without the most recent vehicle decal affixed to the windscreen is in violation of applicable airport rules and regulations and will be subject to Impounding.",
  "If applicant intends to sell his/her vehicle or the vehicle is no longer owned by the applicant, the decal issued should be removed and returned to the Pass Control office immediately.",
  "Parking privilege is only extended to the applicant of the vehicle decal.",
] as const;

export const COMPANY_MAX = 255;
export const PHONE_MAX = 30;
export const REGISTRATION_MAX = 50;
export const OTHER_MAX = 255;
export const DECAL_MAX = 50;
export const RECIPIENT_MAX = 255;

/** What was typed, given back so that a page without scripts keeps it. */
export interface ParkingValues {
  action: string;
  company: string;
  insuranceExpiry: string;
  insuranceIssue: string;
  other: string;
  phone: string;
  registration: string;
}

export interface ParkingFormState extends SetupFormState {
  values?: ParkingValues;
}

export interface DecalValues {
  decal: string;
  from: string;
  recipient: string;
  to: string;
}

export interface DecalFormState extends SetupFormState {
  values?: DecalValues;
}

/** An application as the form shows it. */
export function parkingValues(permit: ParkingPermitPublic): ParkingValues {
  return {
    action: permit.action_requested,
    company: permit.company_name ?? "",
    insuranceExpiry: permit.vehicle_insurance_expiry_date ?? "",
    insuranceIssue: permit.vehicle_insurance_issue_date ?? "",
    other: permit.action_other_detail ?? "",
    phone: permit.phone ?? "",
    registration: permit.vehicle_registration_no,
  };
}

/**
 * Whether the person can still change and send this application here: their own,
 * returned or never sent, and of the department they work in now. The API refuses the
 * rest.
 */
export function canChangeParking(
  permit: ParkingPermitPublic,
  userId: string,
  departmentId: string | null | undefined
): boolean {
  return (
    (permit.status === "DRAFT" || permit.status === "RETURNED") &&
    permit.user_id === userId &&
    permit.submitted_by_user_id === userId &&
    permit.department_id === departmentId
  );
}

/** Approved, and nobody has given out the decal yet. */
export function waitsForDecal(permit: ParkingPermitPublic): boolean {
  return permit.status === "APPROVED" && !permit.issued_at;
}

/** The keys that open the applications of a department; the API decides per department. */
export const PARKING_READ_KEY = "parking.permit.read.department";
export const PARKING_ISSUE_KEY = "parking.permit.issue";
