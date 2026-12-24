import "server-only";

import type { RequestKind, RequestState } from "@barrelsgd/api-client";
import {
  requestsGetRequest,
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

export function loadRequest(token: string, slug: string, id: string) {
  return load(token, slug, (orgId) => {
    const path = { request_id: safeId(id) };
    return orgRequest(token, orgId, senderRequestDetailSchema, (client) =>
      requestsGetRequest({ client, path }).unwrap()
    );
  });
}
