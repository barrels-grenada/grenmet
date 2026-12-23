import "server-only";

import type {
  CaseActionCreate,
  CaseActionStatus,
  CaseActionUpdate,
  CaseCreate,
  CaseRiskAssessmentCreate,
  CaseStatus,
  CaseStatusChange,
  CaseUpdate,
  InvestigationUpdate,
} from "@barrelsgd/api-client";
import {
  caseActionPublicSchema,
  caseDetailSchema,
  casePageSchema,
  caseRiskAssessmentPublicSchema,
  caseRiskGridPublicSchema,
  contributingFactorPublicSchema,
  investigationPublicSchema,
  memberListPublicSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { orgRequest, safeId } from "@/lib/api";

/** Everything a call needs to know: whose token, which organisation and programme. */
export interface SafetyScope {
  accessToken: string;
  organisationId: string;
  /** The programme's address part, such as `safety`. */
  programme: string;
}

type Method = Parameters<typeof orgRequest>[0];

function call<T>(
  scope: SafetyScope,
  method: Method,
  path: string,
  parser: { parse: (payload: unknown) => T },
  body?: unknown
): Promise<T> {
  return orgRequest(
    method,
    `/cases/org/${safeId(scope.programme)}${path}`,
    parser,
    scope.accessToken,
    scope.organisationId,
    body
  );
}

const at = (caseId: string) => `/cases/${safeId(caseId)}`;

export function getRiskGrid(scope: SafetyScope) {
  return call(scope, "GET", "/risk-grid", caseRiskGridPublicSchema);
}

export function listCases(
  scope: SafetyScope,
  filter: { page?: number; size?: number; status?: CaseStatus }
) {
  const query = new URLSearchParams({
    page: String(filter.page ?? 1),
    size: String(filter.size ?? 100),
  });
  if (filter.status) query.set("status", filter.status);
  return call(scope, "GET", `/cases?${query}`, casePageSchema);
}

export function getCase(scope: SafetyScope, caseId: string) {
  return call(scope, "GET", at(caseId), caseDetailSchema);
}

export function createCase(scope: SafetyScope, body: CaseCreate) {
  return call(scope, "POST", "/cases", caseDetailSchema, body);
}

export function updateCase(
  scope: SafetyScope,
  caseId: string,
  body: CaseUpdate
) {
  return call(scope, "PATCH", at(caseId), caseDetailSchema, body);
}

export function changeCaseStatus(
  scope: SafetyScope,
  caseId: string,
  body: CaseStatusChange
) {
  return call(scope, "POST", `${at(caseId)}/status`, caseDetailSchema, body);
}

export function assessRisk(
  scope: SafetyScope,
  caseId: string,
  body: CaseRiskAssessmentCreate
) {
  return call(
    scope,
    "POST",
    `${at(caseId)}/risk-assessments`,
    caseRiskAssessmentPublicSchema,
    body
  );
}

export function acceptRisk(
  scope: SafetyScope,
  caseId: string,
  assessmentId: string,
  note: string
) {
  return call(
    scope,
    "POST",
    `${at(caseId)}/risk-assessments/${safeId(assessmentId)}/acceptance`,
    caseRiskAssessmentPublicSchema,
    { note }
  );
}

export function createAction(
  scope: SafetyScope,
  caseId: string,
  body: CaseActionCreate
) {
  return call(
    scope,
    "POST",
    `${at(caseId)}/actions`,
    caseActionPublicSchema,
    body
  );
}

export function updateAction(
  scope: SafetyScope,
  caseId: string,
  actionId: string,
  body: CaseActionUpdate
) {
  return call(
    scope,
    "PATCH",
    `${at(caseId)}/actions/${safeId(actionId)}`,
    caseActionPublicSchema,
    body
  );
}

export function changeActionStatus(
  scope: SafetyScope,
  caseId: string,
  actionId: string,
  status: CaseActionStatus
) {
  return call(
    scope,
    "POST",
    `${at(caseId)}/actions/${safeId(actionId)}/status`,
    caseActionPublicSchema,
    { status }
  );
}

export function listFactors(scope: SafetyScope) {
  return call(
    scope,
    "GET",
    "/contributing-factors",
    z.array(contributingFactorPublicSchema)
  );
}

export function writeInvestigation(
  scope: SafetyScope,
  caseId: string,
  body: InvestigationUpdate
) {
  return call(
    scope,
    "PATCH",
    `${at(caseId)}/investigation`,
    investigationPublicSchema,
    body
  );
}

/** Submit and approve take no body; return and waiver take a reason. */
export function decideInvestigation(
  scope: SafetyScope,
  caseId: string,
  step: "approve" | "return" | "submit" | "waiver",
  reason?: string
) {
  return call(
    scope,
    "POST",
    `${at(caseId)}/investigation/${step}`,
    investigationPublicSchema,
    reason === undefined ? undefined : { reason }
  );
}

/** The active members with their user ids. FastAPI gives it to owners and admins only. */
export async function listPeople(scope: SafetyScope) {
  const page = await orgRequest(
    "GET",
    `/organisations/${safeId(scope.organisationId)}/members?size=1000`,
    memberListPublicSchema,
    scope.accessToken,
    scope.organisationId
  );
  return page.data.map((m) => ({
    id: m.user_id,
    name: m.full_name.trim() || "Member without a name",
  }));
}
