import "server-only";

import type {
  BudgetRequestStatus,
  ClientInstance,
} from "@barrelsgd/api-client";
import {
  budgetDeputyPersonSchema,
  budgetDeputyPublicSchema,
  budgetRequestListPublicSchema,
  budgetRequestPublicSchema,
  storesAccessPublicSchema,
  storesApproveBudgetRequest,
  storesCancelBudgetRequest,
  storesCreateBudgetRequest,
  storesGetAccess,
  storesGetBudgetDeputy,
  storesGetBudgetRequest,
  storesListBudgetRequests,
  storesListPossibleBudgetDeputies,
  storesReceiveBudgetRequest,
  storesRejectBudgetRequest,
  storesReturnBudgetRequest,
  storesSetBudgetDeputy,
  storesSubmitBudgetRequest,
  storesUpdateBudgetRequest,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import type {
  approveSchema,
  askSchema,
  changeSchema,
  deputySchema,
  reasonSchema,
  receiveSchema,
  seenSchema,
} from "@/lib/budget/inputs";
import { BUDGET_SUBJECT } from "@/lib/budget/pages";
import { budgetOn } from "@/lib/budget/switch";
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

const listOf = (
  token: string,
  orgId: string,
  show: Show,
  { page = 1, size = PAGE } = {}
) =>
  orgRequest(token, orgId, budgetRequestListPublicSchema, (client) =>
    storesListBudgetRequests({
      client,
      query: { ...FILTERS[show], page, size },
    }).unwrap()
  );

/** How many there are, without reading them. */
const countOf = async (token: string, orgId: string, show: Show) =>
  (await listOf(token, orgId, show, { size: 1 })).count;

/**
 * The list opens on what this person has to do, else on their own requests. A
 * deputy named earlier keeps some requests, so the count decides and not the role.
 */
export function loadBudget(
  token: string,
  slug: string,
  asked?: Show,
  page?: number
) {
  return load(token, slug, async (orgId) => {
    const access = await budgetAccess(token, orgId);
    if (!access.can_read_budget_requests) {
      // Who only names the deputy finds the way there from here.
      if (!access.can_manage_budget_deputy) throw new OpsApiError(403);
      return { access, list: null };
    }
    const receives = access.can_receive_budget_requests;
    const [waiting, approved] = await Promise.all([
      countOf(token, orgId, "waiting"),
      receives ? countOf(token, orgId, "approved") : 0,
    ]);
    const decides =
      (access.budget_steps_held ?? []).length > 0 ||
      access.is_budget_deputy ||
      waiting > 0;
    const offered: Partial<Record<Show, number | null>> = {
      ...(decides ? { waiting } : {}),
      ...(receives ? { approved } : {}),
      mine: null,
      all: null,
    };
    const choices = Object.keys(offered) as Show[];
    // The first list with something to do, else the first one of the role.
    const usual = choices.find((one) => offered[one]) ?? choices[0] ?? "mine";
    const show = asked ?? usual;
    return {
      access,
      list: {
        offered,
        page: await listOf(token, orgId, show, { page }),
        show,
      },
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
      // Only for the suggested lines: without them the form works as well.
      access.can_read_budget_requests
        ? listOf(token, orgId, "mine").catch(() => null)
        : null,
    ]);
    const lines = (mine?.data ?? []).flatMap(({ budget_line }) =>
      budget_line ? [budget_line] : []
    );
    return { access, draft, lines };
  });
}

/** Who the deputy is and who can be named. */
export function loadDeputy(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const access = await budgetAccess(token, orgId);
    if (!access.can_manage_budget_deputy) throw new OpsApiError(403);
    const [deputy, people] = await Promise.all([
      orgRequest(token, orgId, budgetDeputyPublicSchema, (client) =>
        storesGetBudgetDeputy({ client }).unwrap()
      ),
      orgRequest(token, orgId, z.array(budgetDeputyPersonSchema), (client) =>
        storesListPossibleBudgetDeputies({ client }).unwrap()
      ),
    ]);
    return { access, deputy, people };
  });
}

async function writeBudget(
  token: string,
  slug: string,
  run: Parameters<typeof write>[3]
): Promise<ActionResult> {
  if (!(await budgetOn())) {
    return {
      kind: "failed",
      message: "Nothing was saved: Budget is currently unavailable.",
      refused: true,
    };
  }
  return write(token, slug, CONFLICT, run);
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
  writeBudget(token, slug, async (orgId) => {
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

export const nameDeputy: Step<typeof deputySchema> = (token, slug, _, body) =>
  writeBudget(token, slug, async (orgId) => {
    await budgetAccess(token, orgId);
    await orgRequest(token, orgId, budgetDeputyPublicSchema, (client) =>
      storesSetBudgetDeputy({ body, client }).unwrap()
    );
    return {
      kind: "ok",
      message: BUDGET_SUBJECT["budget-deputy"],
      to: `/${encodeURIComponent(slug)}/budget/deputy`,
    };
  });
