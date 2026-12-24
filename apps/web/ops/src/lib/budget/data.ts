import "server-only";

import type {
  BudgetRequestStatus,
  ClientInstance,
} from "@barrelsgd/api-client";
import {
  budgetRequestListPublicSchema,
  budgetRequestPublicSchema,
  storesAccessPublicSchema,
  storesApproveBudgetRequest,
  storesCancelBudgetRequest,
  storesCreateBudgetRequest,
  storesGetAccess,
  storesGetBudgetRequest,
  storesListBudgetRequests,
  storesReceiveBudgetRequest,
  storesRejectBudgetRequest,
  storesReturnBudgetRequest,
  storesSubmitBudgetRequest,
  storesUpdateBudgetRequest,
} from "@barrelsgd/api-client";
import { cache } from "react";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import type {
  approveSchema,
  askSchema,
  changeSchema,
  reasonSchema,
  receiveSchema,
  seenSchema,
} from "@/lib/budget/inputs";
import { BUDGET_SUBJECT } from "@/lib/budget/pages";
import { onceHeaders } from "@/lib/once";
import { load, write } from "@/lib/org-calls";

const CONFLICT =
  "This request changed since you opened it. Read it again, then decide.";
const PAGE = 50;

/**
 * What the person may do with budget requests. The stores follow the employment
 * record and not the address, so another organisation's page shows nothing of them.
 */
export const budgetAccess = cache(async (token: string, orgId: string) => {
  const access = await orgRequest(
    token,
    orgId,
    storesAccessPublicSchema,
    (client) => storesGetAccess({ client }).unwrap()
  );
  if (access.organisation_id !== orgId) throw new OpsApiError(403);
  return access;
});

export type Show = "all" | "approved" | "mine" | "waiting";

const FILTERS: Record<
  Show,
  { mine?: boolean; status?: BudgetRequestStatus[]; waiting_for_me?: boolean }
> = {
  all: {},
  approved: { status: ["approved"] },
  mine: { mine: true },
  waiting: { waiting_for_me: true },
};

const listOf = (token: string, orgId: string, show: Show, size = PAGE) =>
  orgRequest(token, orgId, budgetRequestListPublicSchema, (client) =>
    storesListBudgetRequests({
      client,
      query: { ...FILTERS[show], size },
    }).unwrap()
  );

/** The list opens on what this person has to do, else on their own requests. */
export function loadBudget(token: string, slug: string, asked?: Show) {
  return load(token, slug, async (orgId) => {
    const access = await budgetAccess(token, orgId);
    if (!access.can_read_budget_requests) throw new OpsApiError(403);
    const decides =
      (access.budget_steps_held ?? []).length > 0 || access.is_budget_deputy;
    const usual: Show = access.can_receive_budget_requests
      ? "approved"
      : "mine";
    const show = asked ?? (decides ? "waiting" : usual);
    return {
      access,
      decides,
      page: await listOf(token, orgId, show),
      show,
    };
  });
}

const requestOf = (token: string, orgId: string, id: string) =>
  orgRequest(token, orgId, budgetRequestPublicSchema, (client) =>
    storesGetBudgetRequest({
      client,
      path: { request_id: safeId(id) },
    }).unwrap()
  );

export function loadRequest(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    await budgetAccess(token, orgId);
    return requestOf(token, orgId, id);
  });
}

/** The form: a draft to change, or an empty one with the lines used before. */
export function loadForm(token: string, slug: string, id?: string) {
  return load(token, slug, async (orgId) => {
    const access = await budgetAccess(token, orgId);
    const [draft, mine] = await Promise.all([
      id ? requestOf(token, orgId, id) : null,
      access.can_read_budget_requests ? listOf(token, orgId, "mine") : null,
    ]);
    const lines = (mine?.data ?? []).flatMap(({ budget_line }) =>
      budget_line ? [budget_line] : []
    );
    return { access, draft, lines };
  });
}

type Form = keyof typeof BUDGET_SUBJECT;
type Step<S extends z.ZodType> = (
  token: string,
  slug: string,
  id: string,
  input: z.output<S>
) => Promise<ActionResult>;

/** One write that leads to the page of the request. */
const save = (
  token: string,
  slug: string,
  form: Form,
  operation: (client: ClientInstance) => Promise<unknown>
) =>
  write(token, slug, CONFLICT, async (orgId) => {
    await budgetAccess(token, orgId);
    const saved = await orgRequest(
      token,
      orgId,
      budgetRequestPublicSchema,
      operation
    );
    return {
      kind: "ok",
      message: BUDGET_SUBJECT[form],
      // A request sent back is a draft again, which only the person who asked reads.
      to: `/${encodeURIComponent(slug)}/budget${form === "budget-return" ? "" : `/${encodeURIComponent(saved.id)}`}`,
    };
  });

export const ask: Step<typeof askSchema> = (
  token,
  slug,
  _,
  { request, ...body }
) =>
  save(token, slug, "budget-ask", (client) =>
    storesCreateBudgetRequest({
      body,
      client,
      headers: onceHeaders(request),
    }).unwrap()
  );

const path = (id: string) => ({ request_id: safeId(id) });

export const change: Step<typeof changeSchema> = (token, slug, id, body) =>
  save(token, slug, "budget-change", (client) =>
    storesUpdateBudgetRequest({ body, client, path: path(id) }).unwrap()
  );

export const sendIt: Step<typeof seenSchema> = (token, slug, id, body) =>
  save(token, slug, "budget-send", (client) =>
    storesSubmitBudgetRequest({ body, client, path: path(id) }).unwrap()
  );

export const cancel: Step<typeof seenSchema> = (token, slug, id, body) =>
  save(token, slug, "budget-cancel", (client) =>
    storesCancelBudgetRequest({ body, client, path: path(id) }).unwrap()
  );

export const approve: Step<typeof approveSchema> = (token, slug, id, body) =>
  save(token, slug, "budget-approve", (client) =>
    storesApproveBudgetRequest({ body, client, path: path(id) }).unwrap()
  );

export const refuse: Step<typeof reasonSchema> = (token, slug, id, body) =>
  save(token, slug, "budget-refuse", (client) =>
    storesRejectBudgetRequest({ body, client, path: path(id) }).unwrap()
  );

export const giveBack: Step<typeof reasonSchema> = (token, slug, id, body) =>
  save(token, slug, "budget-return", (client) =>
    storesReturnBudgetRequest({ body, client, path: path(id) }).unwrap()
  );

export const receive: Step<typeof receiveSchema> = (token, slug, id, body) =>
  save(token, slug, "budget-receive", (client) =>
    storesReceiveBudgetRequest({ body, client, path: path(id) }).unwrap()
  );
