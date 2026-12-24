import "server-only";

import type {
  RequestAssignee,
  RequestKind,
  RequestState,
} from "@barrelsgd/api-client";
import {
  requestAssigneesSchema,
  requestSettingsPublicSchema,
  requestsGetRequest,
  requestsGetRequestSettings,
  requestsListRequestAssignees,
  requestsListRequests,
  senderRequestDetailSchema,
  senderRequestPageSchema,
} from "@barrelsgd/api-client";
import { orgRequest, safeId } from "@/lib/api";
import { load } from "@/lib/reports";

export const REQUESTS_ON_PAGE = 25;

export interface InboxFilters {
  kind?: RequestKind;
  mine: boolean;
  page: number;
  state: RequestState;
}

export function loadInbox(token: string, slug: string, filters: InboxFilters) {
  const query = { ...filters, size: REQUESTS_ON_PAGE };
  return load(token, slug, (orgId) =>
    orgRequest(token, orgId, senderRequestPageSchema, (client) =>
      requestsListRequests({ client, query }).unwrap()
    )
  );
}

export function readRequest(token: string, orgId: string, id: string) {
  const path = { request_id: safeId(id) };
  return orgRequest(token, orgId, senderRequestDetailSchema, (client) =>
    requestsGetRequest({ client, path }).unwrap()
  );
}

/** Whom a request can be given to. */
export interface Choices {
  /** Null when the list could not be read. */
  people: RequestAssignee[] | null;
  /** Null when the settings could not be read. */
  teams: string[] | null;
}

/** The page still works without them, so a failure here is not a failure of the page. */
async function choicesOf(
  token: string,
  orgId: string,
  id: string
): Promise<Choices> {
  const path = { request_id: safeId(id) };
  const [people, settings] = await Promise.all([
    orgRequest(token, orgId, requestAssigneesSchema, (client) =>
      requestsListRequestAssignees({ client, path }).unwrap()
    ).catch(() => null),
    orgRequest(token, orgId, requestSettingsPublicSchema, (client) =>
      requestsGetRequestSettings({ client }).unwrap()
    ).catch(() => null),
  ]);
  return { people: people?.data ?? null, teams: settings?.teams ?? null };
}

export function loadRequest(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const request = await readRequest(token, orgId, id);
    const choices = request.steps.includes("assign")
      ? await choicesOf(token, orgId, id)
      : { people: [], teams: [] };
    return { choices, request };
  });
}
