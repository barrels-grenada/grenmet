import "server-only";

import type {
  CaseActionCreate,
  CaseActionStatusChange,
  CaseActionUpdate,
  CaseCreate,
  CaseDecisionVersion,
  CaseOrder,
  CaseRiskAcceptance,
  CaseRiskAssessmentCreate,
  CaseRiskFilter,
  CaseStatus,
  CaseStatusChange,
  CaseUpdate,
  ClientInstance,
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
  casesAcceptRisk,
  casesApproveInvestigation,
  casesChangeActionStatus,
  casesChangeCaseStatus,
  casesCreateAction,
  casesCreateCase,
  casesCreateRiskAssessment,
  casesGetCase,
  casesGetMyAccess,
  casesGetMyWork,
  casesGetRiskGrid,
  casesListCases,
  casesListContributingFactors,
  casesListMembers,
  casesReturnInvestigation,
  casesSubmitInvestigation,
  casesUpdateAction,
  casesUpdateCase,
  casesUpdateInvestigation,
  casesWaiveInvestigation,
  caseWorkPublicSchema,
  contributingFactorPublicSchema,
  investigationPublicSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { orgRequest, safeId } from "@/lib/api";
import { onceHeaders } from "@/lib/once";

/** Everything a call needs to know: whose token, which organisation and programme. */
export interface SafetyScope {
  accessToken: string;
  organisationId: string;
  /** The programme's address part, such as `safety`. */
  programme: string;
}

/** Run a generated operation of the programme; `path` holds its address part. */
function call<T>(
  scope: SafetyScope,
  parser: { parse: (payload: unknown) => T },
  operation: (
    client: ClientInstance,
    path: { programme: string }
  ) => Promise<unknown>
): Promise<T> {
  const path = { programme: safeId(scope.programme) };
  return orgRequest(scope.accessToken, scope.organisationId, parser, (client) =>
    operation(client, path)
  );
}

/** The keys the person holds; refused when they may not read the programme. */
export function getAccess(scope: SafetyScope) {
  return call(scope, caseAccessSchema, (client, path) =>
    casesGetMyAccess({ client, path }).unwrap()
  );
}

/** What waits for the person, counted over all open issues. */
export function getWork(scope: SafetyScope) {
  return call(scope, caseWorkPublicSchema, (client, path) =>
    casesGetMyWork({ client, path }).unwrap()
  );
}

/** The most FastAPI gives at once. */
const MEMBERS = 1000;

/** The people an action can be given to. */
export function listMembers(scope: SafetyScope) {
  return call(scope, caseMemberListPublicSchema, (client, path) =>
    casesListMembers({ client, path, query: { size: MEMBERS } }).unwrap()
  );
}

export function getRiskGrid(scope: SafetyScope) {
  return call(scope, caseRiskGridPublicSchema, (client, path) =>
    casesGetRiskGrid({ client, path }).unwrap()
  );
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
  const query = {
    page: filter.page ?? 1,
    size: filter.size ?? 100,
    status: filter.status,
    open_only: filter.openOnly || undefined,
    order: filter.order,
    risk: filter.risk,
    source_kind: filter.source?.kind,
    source_id: filter.source?.id,
  };
  return call(scope, casePageSchema, (client, path) =>
    casesListCases({ client, path, query }).unwrap()
  );
}

export function getCase(scope: SafetyScope, caseId: string) {
  const ids = { case_id: safeId(caseId) };
  return call(scope, caseDetailSchema, (client, path) =>
    casesGetCase({ client, path: { ...path, ...ids } }).unwrap()
  );
}

export function createCase(
  scope: SafetyScope,
  body: CaseCreate,
  request?: string
) {
  return call(scope, caseDetailSchema, (client, path) =>
    casesCreateCase({
      client,
      path,
      body,
      headers: onceHeaders(request),
    }).unwrap()
  );
}

export function updateCase(
  scope: SafetyScope,
  caseId: string,
  body: CaseUpdate
) {
  const ids = { case_id: safeId(caseId) };
  return call(scope, caseDetailSchema, (client, path) =>
    casesUpdateCase({ client, path: { ...path, ...ids }, body }).unwrap()
  );
}

export function changeCaseStatus(
  scope: SafetyScope,
  caseId: string,
  body: CaseStatusChange
) {
  const ids = { case_id: safeId(caseId) };
  return call(scope, caseDetailSchema, (client, path) =>
    casesChangeCaseStatus({ client, path: { ...path, ...ids }, body }).unwrap()
  );
}

export function assessRisk(
  scope: SafetyScope,
  caseId: string,
  body: CaseRiskAssessmentCreate,
  request?: string
) {
  const ids = { case_id: safeId(caseId) };
  return call(scope, caseRiskAssessmentPublicSchema, (client, path) =>
    casesCreateRiskAssessment({
      client,
      path: { ...path, ...ids },
      body,
      headers: onceHeaders(request),
    }).unwrap()
  );
}

export function acceptRisk(
  scope: SafetyScope,
  caseId: string,
  assessmentId: string,
  body: CaseRiskAcceptance
) {
  const ids = { case_id: safeId(caseId), assessment_id: safeId(assessmentId) };
  return call(scope, caseRiskAssessmentPublicSchema, (client, path) =>
    casesAcceptRisk({ client, path: { ...path, ...ids }, body }).unwrap()
  );
}

export function createAction(
  scope: SafetyScope,
  caseId: string,
  body: CaseActionCreate,
  request?: string
) {
  const ids = { case_id: safeId(caseId) };
  return call(scope, caseActionPublicSchema, (client, path) =>
    casesCreateAction({
      client,
      path: { ...path, ...ids },
      body,
      headers: onceHeaders(request),
    }).unwrap()
  );
}

export function updateAction(
  scope: SafetyScope,
  caseId: string,
  actionId: string,
  body: CaseActionUpdate
) {
  const ids = { case_id: safeId(caseId), action_id: safeId(actionId) };
  return call(scope, caseActionPublicSchema, (client, path) =>
    casesUpdateAction({ client, path: { ...path, ...ids }, body }).unwrap()
  );
}

export function changeActionStatus(
  scope: SafetyScope,
  caseId: string,
  actionId: string,
  body: CaseActionStatusChange
) {
  const ids = { case_id: safeId(caseId), action_id: safeId(actionId) };
  return call(scope, caseActionPublicSchema, (client, path) =>
    casesChangeActionStatus({
      client,
      path: { ...path, ...ids },
      body,
    }).unwrap()
  );
}

export function listFactors(scope: SafetyScope) {
  return call(scope, z.array(contributingFactorPublicSchema), (client, path) =>
    casesListContributingFactors({ client, path }).unwrap()
  );
}

export function writeInvestigation(
  scope: SafetyScope,
  caseId: string,
  body: InvestigationUpdate
) {
  const ids = { case_id: safeId(caseId) };
  return call(scope, investigationPublicSchema, (client, path) =>
    casesUpdateInvestigation({
      client,
      path: { ...path, ...ids },
      body,
    }).unwrap()
  );
}

const DECISIONS = {
  approve: casesApproveInvestigation,
  submit: casesSubmitInvestigation,
};

const REASONED = {
  return: casesReturnInvestigation,
  waiver: casesWaiveInvestigation,
};

/** Submit or approve: only the version the person saw. */
export function decideInvestigation(
  scope: SafetyScope,
  caseId: string,
  step: keyof typeof DECISIONS,
  body: CaseDecisionVersion
) {
  const ids = { case_id: safeId(caseId) };
  return call(scope, investigationPublicSchema, (client, path) =>
    DECISIONS[step]({ client, path: { ...path, ...ids }, body }).unwrap()
  );
}

/** Return or waive: these need a reason too. */
export function decideWithReason(
  scope: SafetyScope,
  caseId: string,
  step: keyof typeof REASONED,
  body: InvestigationReturn
) {
  const ids = { case_id: safeId(caseId) };
  return call(scope, investigationPublicSchema, (client, path) =>
    REASONED[step]({ client, path: { ...path, ...ids }, body }).unwrap()
  );
}
