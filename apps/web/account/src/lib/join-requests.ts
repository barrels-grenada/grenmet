import "server-only";

import {
  organisationsAskToJoin,
  organisationsDecideOrgJoinRequest,
  organisationsListMyJoinRequests,
  organisationsListOrgJoinRequests,
  organisationsWithdrawJoinRequest,
} from "@barrelsgd/api-client";
import { bearerClient } from "./account-organisations";
import { orgClient } from "./org-rewards";
import { errorCode, errorStatus } from "./org-rewards-errors";

/** Asking to join an organisation, and answering such a request. */

export function askToJoin(
  accessToken: string,
  organisation: string,
  app: string | null
) {
  return organisationsAskToJoin({
    body: { app, organisation },
    client: bearerClient(accessToken),
  }).unwrap();
}

export function listMyJoinRequests(accessToken: string) {
  return organisationsListMyJoinRequests({
    client: bearerClient(accessToken),
  }).unwrap();
}

export function withdrawJoinRequest(accessToken: string, requestId: string) {
  return organisationsWithdrawJoinRequest({
    client: bearerClient(accessToken),
    path: { request_id: requestId },
  }).unwrap();
}

export function listJoinRequestsTo(
  accessToken: string,
  organisationId: string
) {
  return organisationsListOrgJoinRequests({
    client: orgClient(accessToken, organisationId),
    path: { organisation_id: organisationId },
  }).unwrap();
}

export function decideJoinRequest(
  accessToken: string,
  organisationId: string,
  requestId: string,
  accept: boolean
) {
  return organisationsDecideOrgJoinRequest({
    body: { accept },
    client: orgClient(accessToken, organisationId),
    path: { organisation_id: organisationId, request_id: requestId },
  }).unwrap();
}

export type AskFailure =
  | "already-member"
  | "failed"
  | "invalid"
  | "too-many"
  | "unverified"
  | "wait";

export function describeAskFailure(error: unknown): AskFailure {
  switch (errorStatus(error)) {
    case 403:
      return "unverified";
    case 409:
      return errorCode(error) === "TOO_MANY_JOIN_REQUESTS"
        ? "too-many"
        : "already-member";
    case 422:
      return "invalid";
    case 429:
      return "wait";
    default:
      return "failed";
  }
}

export type AnswerFailure = "answered" | "failed" | "no-login" | "not-allowed";

export function describeAnswerFailure(error: unknown): AnswerFailure {
  switch (errorStatus(error)) {
    case 402:
      return "no-login";
    case 403:
      return "not-allowed";
    // Somebody else answered first, or the person took the request back.
    case 404:
    case 409:
      return "answered";
    default:
      return "failed";
  }
}
