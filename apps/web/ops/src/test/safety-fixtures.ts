import type {
  CaseActionPublic,
  CaseDetail,
  CaseRiskAssessmentPublic,
  CaseRiskGridPublic,
  InvestigationPublic,
} from "@barrelsgd/api-client";

/** Made-up safety data for the tests. No real person, place or event. */
export const ME = "00000000-0000-4000-8000-000000000001";
export const OTHER = "00000000-0000-4000-8000-000000000002";
/** As FastAPI sends a version: six decimals, which a `Date` would lose. */
export const AT = "2026-12-20T12:00:00.123456Z";
export const LATER = "2026-12-22T09:30:00.654321Z";

export function anAction(over: Partial<CaseActionPublic> = {}) {
  return {
    can_verify: false,
    case_id: "cas_1",
    created_at: AT,
    description: null,
    done_by: null,
    done_by_name: null,
    done_at: null,
    due_date: "2026-12-30",
    id: "caa_1",
    overdue: false,
    owner_name: "Test Person",
    owner_user_id: OTHER,
    progress_note: null,
    status: "open",
    title: "Repaint the stop line",
    updated_at: AT,
    verified_at: null,
    verified_by: null,
    verified_by_name: null,
    ...over,
  } satisfies CaseActionPublic;
}

export function aRisk(over: Partial<CaseRiskAssessmentPublic> = {}) {
  return {
    acceptance_note: null,
    accepted_at: null,
    accepted_by: null,
    accepted_by_name: null,
    assessed_by: OTHER,
    assessed_by_name: "Test Person",
    band: "tolerable",
    created_at: AT,
    id: "car_1",
    index: "3C",
    kind: "residual",
    likelihood: 3,
    likelihood_label: "Remote",
    rationale: null,
    severity: "C",
    severity_label: "Major",
    updated_at: AT,
    ...over,
  } satisfies CaseRiskAssessmentPublic;
}

export function anInvestigation(over: Partial<InvestigationPublic> = {}) {
  return {
    can_decide: false,
    case_id: "cas_1",
    contributing_factors: [],
    created_at: AT,
    decided_at: null,
    decided_by: null,
    id: "civ_1",
    no_investigation_reason: null,
    return_reason: null,
    returned_at: null,
    returned_by: null,
    root_cause: "No repaint schedule",
    status: "draft",
    submitted_at: null,
    submitted_by: null,
    unsafe_acts: null,
    unsafe_conditions: null,
    updated_at: AT,
    what_happened: "A vehicle passed the faded line",
    why_steps: [{ answer: "It was faded", question: "Why was it missed?" }],
    ...over,
  } satisfies InvestigationPublic;
}

export function anIssue(over: Partial<CaseDetail> = {}): CaseDetail {
  return {
    actions: [],
    close_reason: null,
    closed_at: null,
    closed_by: null,
    closed_no_risk: false,
    created_at: AT,
    current_risk: null,
    description: null,
    id: "cas_1",
    investigation: null,
    investigation_status: null,
    location: null,
    next_due_date: null,
    occurred_at: null,
    overdue_actions: 0,
    programme: "safety",
    reference: "SAF-2026-0001",
    reopened_at: null,
    reported_by: OTHER,
    reported_by_name: "Test Person",
    risk_assessments: [],
    source: null,
    status: "reported",
    title: "Faded stop line",
    updated_at: AT,
    ...over,
  };
}

export const EVERY_KEY = [
  "safety.actions.verify",
  "safety.cases.close",
  "safety.cases.read",
  "safety.cases.write",
  "safety.investigation.approve",
  "safety.risk.accept",
];

const INTOLERABLE = ["5A", "5B", "5C", "4A", "4B", "3A"];
const ACCEPTABLE = ["3E", "2D", "2E", "1B", "1C", "1D", "1E"];

/** The ICAO example grid, as FastAPI sends it for an organisation without its own. */
export function aGrid(): CaseRiskGridPublic {
  const likelihoods = [
    { label: "Frequent", value: 5 },
    { label: "Occasional", value: 4 },
    { label: "Remote", value: 3 },
    { label: "Improbable", value: 2 },
    { label: "Extremely improbable", value: 1 },
  ];
  const severities = [
    { code: "A", label: "Catastrophic" },
    { code: "B", label: "Hazardous" },
    { code: "C", label: "Major" },
    { code: "D", label: "Minor" },
    { code: "E", label: "Negligible" },
  ];
  const cells: CaseRiskGridPublic["cells"] = {};
  for (const { value } of likelihoods) {
    for (const { code } of severities) {
      const index = `${value}${code}`;
      if (INTOLERABLE.includes(index)) cells[index] = "intolerable";
      else if (ACCEPTABLE.includes(index)) cells[index] = "acceptable";
      else cells[index] = "tolerable";
    }
  }
  return { cells, custom: false, likelihoods, severities };
}
