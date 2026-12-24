import "server-only";

import type {
  CaseActionCreate,
  CaseActionStatusChange,
  CaseActionUpdate,
  CaseCreate,
  CaseOrder,
  CaseRiskAcceptance,
  CaseRiskAssessmentCreate,
  CaseRiskFilter,
  CaseStatus,
  CaseStatusChange,
  CaseUpdate,
  CaseVersion,
  InvestigationReturn,
  InvestigationUpdate,
} from "@barrelsgd/api-client";
import {
  caseAccessSchema,
  caseActionPublicSchema,
  caseDetailSchema,
  caseMemberListPublicSchema,
  casePageSchema,
  caseRiskAssessmentPublicSchema,
  caseRiskGridPublicSchema,
  caseWorkPublicSchema,
  contributingFactorPublicSchema,
  investigationPublicSchema,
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

/** The keys the person holds; refused when they may not read the programme. */
export function getAccess(scope: SafetyScope) {
  return call(scope, "GET", "/me", caseAccessSchema);
}

/** What waits for the person, counted over all open issues. */
export function getWork(scope: SafetyScope) {
  return call(scope, "GET", "/work", caseWorkPublicSchema);
}

/** The most FastAPI gives at once. */
const MEMBERS = 1000;

/** The people an action can be given to. */
export function listMembers(scope: SafetyScope) {
  return call(
    scope,
    "GET",
    `/members?size=${MEMBERS}`,
    caseMemberListPublicSchema
  );
}

export function getRiskGrid(scope: SafetyScope) {
  return call(scope, "GET", "/risk-grid", caseRiskGridPublicSchema);
}

export function listCases(
  scope: SafetyScope,
  filter: {
    openOnly?: boolean;
    order?: CaseOrder;
    page?: number;
    risk?: CaseRiskFilter;
    size?: number;
    source?: { id: string; kind: string };
    status?: CaseStatus;
  }
) {
  const query = new URLSearchParams({
    page: String(filter.page ?? 1),
    size: String(filter.size ?? 100),
  });
  if (filter.status) query.set("status", filter.status);
  if (filter.openOnly) query.set("open_only", "true");
  if (filter.order) query.set("order", filter.order);
  if (filter.risk) query.set("risk", filter.risk);
  if (filter.source) {
    query.set("source_kind", filter.source.kind);
    query.set("source_id", filter.source.id);
  }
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
  body: CaseRiskAcceptance
) {
  return call(
    scope,
    "POST",
    `${at(caseId)}/risk-assessments/${safeId(assessmentId)}/acceptance`,
    caseRiskAssessmentPublicSchema,
    body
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
  body: CaseActionStatusChange
) {
  return call(
    scope,
    "POST",
    `${at(caseId)}/actions/${safeId(actionId)}/status`,
    caseActionPublicSchema,
    body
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

/** Return and waiver need a reason; submit and approve only the version. */
export function decideInvestigation(
  scope: SafetyScope,
  caseId: string,
  step: "approve" | "return" | "submit" | "waiver",
  body: CaseVersion | InvestigationReturn
) {
  return call(
    scope,
    "POST",
    `${at(caseId)}/investigation/${step}`,
    investigationPublicSchema,
    body
  );
}
