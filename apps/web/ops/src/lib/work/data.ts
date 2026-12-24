import "server-only";

import type { ClientInstance, WorkOrderStatus } from "@barrelsgd/api-client";
import {
  paginatedResponseWorkOrderPublicSchema,
  workOrderDetailSchema,
  workOrderMeSchema,
  workordersAssignOrder,
  workordersCloseOrder,
  workordersCompleteOrder,
  workordersCreateComment,
  workordersCreatePhoto,
  workordersGetMe,
  workordersGetOrder,
  workordersListOrders,
  workordersPauseOrder,
  workordersSendBackOrder,
  workordersStartOrder,
  workordersUpdateCheck,
} from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { onceHeaders } from "@/lib/once";
import { load, write } from "@/lib/org-calls";
import type { WorkInput, WorkStep } from "@/lib/work/inputs";
import { WORK_SUBJECT } from "@/lib/work/pages";

export const WORK_CONFLICT =
  "Somebody changed this work order since you opened it. Look at it as it is now.";

const UNDER_WAY: WorkOrderStatus[] = [
  "open",
  "assigned",
  "in_progress",
  "waiting",
];
const ENDED: WorkOrderStatus[] = ["done", "closed", "cancelled"];
export const ORDERS_ON_PAGE = 50;

/** Who asks, and the steps they may take; FastAPI checks each again. */
async function meOf(token: string, orgId: string) {
  const { can, user_id } = await orgRequest(
    token,
    orgId,
    workOrderMeSchema,
    (client) => workordersGetMe({ client }).unwrap()
  );
  const has = (key: string) => can.includes(`workorders.${key}`);
  return {
    close: has("orders.close"),
    complete: has("orders.complete"),
    id: user_id,
    note: has("comments.create"),
    pause: has("orders.pause"),
    photo: has("photos.attach"),
    start: has("orders.start"),
    take: has("orders.assign"),
    tick: has("checks.tick"),
  };
}
export type WorkMe = Awaited<ReturnType<typeof meOf>>;

type Filter = NonNullable<
  NonNullable<Parameters<typeof workordersListOrders>[0]>["query"]
>;

function listed(token: string, orgId: string, query: Filter) {
  return orgRequest(
    token,
    orgId,
    paginatedResponseWorkOrderPublicSchema,
    (client) => workordersListOrders({ client, query }).unwrap()
  );
}

/**
 * What this person has, what nobody has, and, for somebody who may close work,
 * what is finished and waits for a check. FastAPI puts late ones first.
 */
export function loadMyWork(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const query: Filter = {
      size: ORDERS_ON_PAGE,
      sort: "due",
      status: UNDER_WAY,
    };
    const me = meOf(token, orgId);
    const toCheck = me.then(({ close }) =>
      close
        ? listed(token, orgId, { size: ORDERS_ON_PAGE, status: ["done"] })
        : null
    );
    const [who, mine, free, finished] = await Promise.all([
      me,
      listed(token, orgId, { ...query, mine: true }),
      listed(token, orgId, { ...query, unassigned: true }),
      toCheck,
    ]);
    return { finished, free, me: who, mine };
  });
}

/** Every order that is under way, or every one that is over, a page at a time. */
export function loadAllWork(
  token: string,
  slug: string,
  { over, page }: { over: boolean; page: number }
) {
  return load(token, slug, async (orgId) => {
    const [me, orders] = await Promise.all([
      meOf(token, orgId),
      listed(token, orgId, {
        page,
        size: ORDERS_ON_PAGE,
        sort: over ? "created" : "due",
        status: over ? ENDED : UNDER_WAY,
      }),
    ]);
    return { me, orders };
  });
}

export function loadOrder(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const path = { order_id: safeId(id) };
    const [me, order] = await Promise.all([
      meOf(token, orgId),
      orgRequest(token, orgId, workOrderDetailSchema, (client) =>
        workordersGetOrder({ client, path }).unwrap()
      ),
    ]);
    return { me, order };
  });
}

/** FastAPI's words when the order moved on meanwhile (`service.py`). */
const MOVED_ON = new Set([
  "The work order cannot make that change",
  "Work order changed. Reload before editing",
  "Work order is locked",
]);

function change(
  form: keyof typeof WORK_SUBJECT,
  run: (
    client: ClientInstance,
    path: { order_id: string },
    me: () => Promise<string>
  ) => Promise<unknown>
) {
  return (token: string, slug: string, id: string): Promise<ActionResult> =>
    write(token, slug, WORK_CONFLICT, async (orgId) => {
      const path = { order_id: safeId(id) };
      const me = async () => (await meOf(token, orgId)).id;
      try {
        await orgRequest(token, orgId, workOrderDetailSchema, (client) =>
          run(client, path, me)
        );
      } catch (error) {
        if (error instanceof OpsApiError && MOVED_ON.has(error.detail ?? "")) {
          return { kind: "conflict", message: WORK_CONFLICT };
        }
        throw error;
      }
      return { kind: "ok", message: WORK_SUBJECT[form] };
    });
}

/** One step on a work order, from what its form sent. */
export const WORK_CHANGES: {
  [S in WorkStep]: (input: WorkInput<S>) => ReturnType<typeof change>;
} = {
  check: ({ check, done, request }) =>
    change("work-check", (client, path) =>
      workordersUpdateCheck({
        body: { done },
        client,
        headers: onceHeaders(request),
        path: { ...path, check_id: safeId(check) },
      }).unwrap()
    ),
  close: ({ request, version }) =>
    change("work-close", (client, path) =>
      workordersCloseOrder({
        body: { version },
        client,
        headers: onceHeaders(request),
        path,
      }).unwrap()
    ),
  complete: ({ request, version }) =>
    change("work-complete", (client, path) =>
      workordersCompleteOrder({
        body: { version },
        client,
        headers: onceHeaders(request),
        path,
      }).unwrap()
    ),
  note: ({ request, text }) =>
    change("work-note", (client, path) =>
      workordersCreateComment({
        body: { text },
        client,
        headers: onceHeaders(request),
        path,
      }).unwrap()
    ),
  pause: ({ request, ...body }) =>
    change("work-pause", (client, path) =>
      workordersPauseOrder({
        body,
        client,
        headers: onceHeaders(request),
        path,
      }).unwrap()
    ),
  photo: ({ file_id, request }) =>
    change("work-photo", (client, path) =>
      workordersCreatePhoto({
        body: { file_id },
        client,
        headers: onceHeaders(request),
        path,
      }).unwrap()
    ),
  return: ({ request, ...body }) =>
    change("work-return", (client, path) =>
      workordersSendBackOrder({
        body,
        client,
        headers: onceHeaders(request),
        path,
      }).unwrap()
    ),
  start: ({ request, version }) =>
    change("work-start", (client, path) =>
      workordersStartOrder({
        body: { version },
        client,
        headers: onceHeaders(request),
        path,
      }).unwrap()
    ),
  // Needs no key: the version lets it through once.
  take: ({ version }) =>
    change("work-take", async (client, path, me) => {
      const assigned_to = await me();
      try {
        return await workordersAssignOrder({
          body: { assigned_to, version },
          client,
          path,
        }).unwrap();
      } catch (error) {
        // The first press may have gone in without an answer.
        const order = await workordersGetOrder({ client, path }).unwrap();
        if (order.assigned_to === assigned_to) return order;
        throw error;
      }
    }),
};
