import type { FieldLabels } from "@barrelsgd/ui/lib/field-label";

/**
 * What each HR form calls a field, by the API's name for it, so that a refused
 * value is named as on the screen. Only where the API's name in plain words
 * ("start_date", "Start date") does not already read the same.
 */
export const ABSENCE_LABELS: FieldLabels = {
  absence_end_time: "Absence to",
  absence_start_time: "Absence from",
  co_approver_user_ids: "Co-approvers",
  expected_shift_code: "Expected shift",
  notes: "Reason(s) — details",
  report_date: "Date",
  user_id: "Employee Name",
};

export const LEAVE_LABELS: FieldLabels = {
  co_approver_user_ids: "Co-approvers",
  leave_address: "Where the leave will be spent",
  leave_type: "Type of Leave",
  professional_appointment_subtype: "Appointment type",
  travel_from_date: "Travel from",
  travel_to_date: "Travel to",
};

export const DAILY_STATUS_LABELS: FieldLabels = {
  affected_operations: "Affected status / efficiency of operations?",
  affected_operations_explanation: "If Yes, explain",
  all_equipment_operational: "All equipment operational?",
  all_personnel_reported_on_time: "All persons reported on time?",
  arrival_time: "Arrival",
  co_approver_user_ids: "Co-approvers",
  departure_time: "Departure",
  equipment_remedy_action: "Equipment remedy / action pending",
  general_remarks: "Operational status comments",
  incident_explanation: "Reason incident reports remain outstanding",
  incident_reports_submitted: "All incident / accident reports submitted?",
  notes: "Personnel notes",
  personnel_explanation: "If No, explain",
  personnel_status: "Reported status",
  personnel_summary: "Absenteeism",
  report_date: "Date",
  shift_code: "Shift",
};

export const SHIFT_EXCHANGE_LABELS: FieldLabels = {
  co_approver_user_ids: "Additional co-approvers",
  counterpart_user_id: "Exchange With",
  reason: "Reason(s) for Request",
  source_date: "Date Requested for Change",
  source_shift_code: "Shift Requested for Change",
  target_date: "Date of Return Shift",
  target_shift_code: "Return Shift",
};

export const PARKING_LABELS: FieldLabels = {
  action_other_detail: "Other action details",
  co_approver_user_ids: "Co-approvers",
  fee_amount: "Fee",
  user_id: "Employee",
  vehicle_insurance_expiry_date: "Insurance expiry date",
  vehicle_insurance_issue_date: "Insurance issue date",
  vehicle_registration_no: "Vehicle registration number",
};

export const STAFF_LABELS: FieldLabels = {
  continuous_service_date: "Verified continuous service date",
  employee_number: "Verified employee number",
  mailbox_ready: "Work email inbox provisioned",
  probation_completed_date: "Verified probation completion date",
  probation_end_date: "Recorded probation end date",
  service_details_source: "HR source for service / probation facts",
};

export const LEAVE_BALANCE_LABELS: FieldLabels = {
  balance: "Verified balance (days)",
  reason: "Reason / source",
};

export const NEW_GRADE_LABELS: FieldLabels = {
  code: "Grade code",
  label: "Grade name",
  rank: "Seniority order",
};

export const GRADE_LABELS: FieldLabels = {
  label: "Grade label",
  rank: "Seniority order",
};

export const NEW_STAFF_LABELS: FieldLabels = {
  email: "Email address",
  grade_id: "Department and grade",
  role_ids: "Roles",
};

export const PAY_LINE_LABELS: FieldLabels = {
  user_id: "Employee",
  work_date: "Date (optional)",
};

export const DEVICE_LABELS: FieldLabels = {
  device_user_id: "Device user ID",
  user_id: "Employee",
};
