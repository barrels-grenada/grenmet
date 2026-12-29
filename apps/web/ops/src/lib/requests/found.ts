import "server-only";

import type { FoundItemState, PropertyCategory } from "@barrelsgd/api-client";
import {
  foundItemPageSchema,
  foundItemPublicSchema,
  requestSettingsPublicSchema,
  requestsCreateFoundItem,
  requestsDisposeFoundItem,
  requestsGetFoundItem,
  requestsGetRequestSettings,
  requestsHandOverFoundItem,
  requestsListFoundItems,
  requestsMatchFoundItem,
  requestsUnmatchFoundItem,
  requestsUpdateFoundItem,
} from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { orgRequest, safeId } from "@/lib/api";
import { onceHeaders } from "@/lib/once";
import { load, write } from "@/lib/org-calls";
import type { ChangeItem, NewItem } from "@/lib/requests/found-inputs";

export const ITEMS_ON_PAGE = 25;
export const ITEM_CONFLICT =
  "This item cannot do that now: a colleague may have changed it. Look at it again first.";
/** Sentences of FastAPI for a program: a state in codes (`transitions.py`), or that `seen`
 * no longer fits. */
const IN_CODES = /^(?:An item that is |The item changed after it was read)/u;

export interface ItemFilters {
  category?: PropertyCategory;
  from?: string;
  page: number;
  state: FoundItemState;
}

/** Null when they could not be read; the form then says so. */
async function airportsOf(token: string, orgId: string) {
  const settings = await orgRequest(
    token,
    orgId,
    requestSettingsPublicSchema,
    (client) => requestsGetRequestSettings({ client }).unwrap()
  ).catch(() => null);
  return settings?.airports ?? null;
}

export function loadItems(token: string, slug: string, filters: ItemFilters) {
  const { category, from, page, state } = filters;
  const query = {
    category,
    found_from: from,
    page,
    size: ITEMS_ON_PAGE,
    state,
  };
  return load(token, slug, async (orgId) => {
    const items = await orgRequest(
      token,
      orgId,
      foundItemPageSchema,
      (client) => requestsListFoundItems({ client, query }).unwrap()
    );
    const airports = items.can_add ? await airportsOf(token, orgId) : [];
    return { airports, items };
  });
}

export function loadItem(token: string, slug: string, id: string) {
  return load(token, slug, (orgId) => {
    const path = { item_id: safeId(id) };
    return orgRequest(token, orgId, foundItemPublicSchema, (client) =>
      requestsGetFoundItem({ client, path }).unwrap()
    );
  });
}

function pageOf(slug: string, id: string): string {
  return `/${encodeURIComponent(slug)}/requests/found-items/${encodeURIComponent(id)}`;
}

export function addItem(
  token: string,
  slug: string,
  { request, writer: _writer, ...body }: NewItem
) {
  return write(token, slug, ITEM_CONFLICT, async (orgId) => {
    const made = await orgRequest(
      token,
      orgId,
      foundItemPublicSchema,
      (client) =>
        requestsCreateFoundItem({
          client,
          body,
          headers: onceHeaders(request),
        }).unwrap()
    );
    // Its page shows the reference that goes on the label.
    return {
      kind: "ok",
      message: "The item is recorded.",
      to: pageOf(slug, made.id),
    };
  });
}

type Client = Parameters<Parameters<typeof orgRequest>[3]>[0];

function operation(id: string, input: ChangeItem) {
  const path = { item_id: safeId(id) };
  return (client: Client): Promise<unknown> => {
    const call = { client, path };
    switch (input.change) {
      case "edit":
        return requestsUpdateFoundItem({ ...call, body: input.body }).unwrap();
      case "match": {
        const body = { request_id: input.request_id };
        return requestsMatchFoundItem({ ...call, body }).unwrap();
      }
      case "unmatch": {
        const { matched_request_id } = input;
        const body = { matched_request_id };
        return requestsUnmatchFoundItem({ ...call, body }).unwrap();
      }
      case "hand_over": {
        const { handed_over_to, matched_request_id, origin_request_id } = input;
        const body = {
          handed_over_to,
          identity_checked: true,
          matched_request_id,
          origin_request_id,
        };
        return requestsHandOverFoundItem({ ...call, body }).unwrap();
      }
      case "dispose": {
        const body = { note: input.note };
        return requestsDisposeFoundItem({ ...call, body }).unwrap();
      }
      default:
        return input satisfies never;
    }
  };
}

export async function changeItem(
  token: string,
  slug: string,
  id: string,
  input: ChangeItem
): Promise<ActionResult> {
  const result = await write(token, slug, ITEM_CONFLICT, async (orgId) => {
    await orgRequest(token, orgId, foundItemPublicSchema, operation(id, input));
    const message = "The found item is changed.";
    if (input.change !== "match") return { kind: "ok", message };
    // The sender still has to be told: that is done on the request.
    const to = `/${encodeURIComponent(slug)}/requests/${encodeURIComponent(input.request_id)}`;
    return { kind: "ok", message, to };
  });
  return result.kind === "conflict" && IN_CODES.test(result.message)
    ? { kind: "conflict", message: ITEM_CONFLICT }
    : result;
}
