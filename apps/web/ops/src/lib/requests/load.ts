import "server-only";

import type {
  RequestAssignee,
  RequestKind,
  RequestState,
} from "@barrelsgd/api-client";
import {
  foundItemPageSchema,
  requestAssigneesSchema,
  requestSettingsPublicSchema,
  requestsGetRequest,
  requestsGetRequestSettings,
  requestsListFoundItems,
  requestsListRequestAssignees,
  requestsListRequests,
  senderRequestDetailSchema,
  senderRequestPageSchema,
} from "@barrelsgd/api-client";
import { orgRequest, safeId } from "@/lib/api";
import { load } from "@/lib/org-calls";

export const REQUESTS_ON_PAGE = 25;

export interface InboxFilters {
  kind?: RequestKind;
  mine: boolean;
  page: number;
  state: RequestState;
}

export function loadInbox(token: string, slug: string, filters: InboxFilters) {
  const query = { ...filters, size: REQUESTS_ON_PAGE };
  return load(token, slug, async (orgId) => {
    const inbox = await orgRequest(
      token,
      orgId,
      senderRequestPageSchema,
      (client) => requestsListRequests({ client, query }).unwrap()
    );
    const [items, settings] = await Promise.allSettled([
      orgRequest(token, orgId, foundItemPageSchema, (client) =>
        requestsListFoundItems({ client, query: { size: 1 } }).unwrap()
      ),
      orgRequest(token, orgId, requestSettingsPublicSchema, (client) =>
        requestsGetRequestSettings({ client }).unwrap()
      ),
    ]);
    return {
      ...inbox,
      canOpenItems: items.status === "fulfilled",
      canOpenSettings: settings.status === "fulfilled",
    };
  });
}

export function readRequest(token: string, orgId: string, id: string) {
  const path = { request_id: safeId(id) };
  return orgRequest(token, orgId, senderRequestDetailSchema, (client) =>
    requestsGetRequest({ client, path }).unwrap()
  );
}

/** Whom a request can be given to. */
export interface Choices {
  people: RequestAssignee[];
  teams: string[];
}

/** Null when they could not be read: the page still works without them. */
async function choicesOf(
  token: string,
  orgId: string,
  id: string
): Promise<Choices | null> {
  const path = { request_id: safeId(id) };
  const list = await orgRequest(
    token,
    orgId,
    requestAssigneesSchema,
    (client) => requestsListRequestAssignees({ client, path }).unwrap()
  ).catch(() => null);
  return list && { people: list.data, teams: list.teams };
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
