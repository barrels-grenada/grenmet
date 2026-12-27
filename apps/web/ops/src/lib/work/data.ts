import "server-only";

import type {
  ClientInstance,
  WorkOrderAssigneePublic,
  WorkOrderStatus,
} from "@barrelsgd/api-client";
import {
  workOrderDetailSchema as knownOrderSchema,
  paginatedResponseWorkOrderAssigneePublicSchema,
  paginatedResponseWorkOrderPublicSchema,
  workOrderEventPublicSchema,
  workOrderMeSchema,
  workordersAssignOrder,
  workordersCloseOrder,
  workordersCompleteOrder,
  workordersCreateComment,
  workordersCreatePhoto,
  workordersGetMe,
  workordersGetOrder,
  workordersListAssignees,
  workordersListOrders,
  workordersPauseOrder,
  workordersSendBackOrder,
  workordersStartOrder,
  workordersTakeOrder,
  workordersUpdateCheck,
} from "@barrelsgd/api-client";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { onceHeaders } from "@/lib/once";
import { load, write } from "@/lib/org-calls";
import type { WorkInput, WorkStep } from "@/lib/work/inputs";
import { WORK_SUBJECT } from "@/lib/work/pages";

export const WORK_CONFLICT =
  "Somebody changed this work order since you opened it. Look at it as it is now.";

/** FastAPI answers without a word when a newer change of the item stands. */
export const TICK_NOT_KEPT =
  "This was not kept: the work order was opened again, or the item was changed, since you opened this page. Look at the page as it is now, and set the item there if it is still right.";
/** For a plain form post, which carries no reason: another refusal reads the same. */
export const TICK_REFUSED =
  "This may not have been kept: the work order changed since you opened this page. Look at the item below, and set it there if it is still right.";

export const GIVE_CONFLICT =
  "This could not be given out now. It may be given out already, somebody may have changed the work order, or that person is not a member any more. Look at it as it is now.";
const REFUSED_GIVE = new Set([404, 409]);

const UNDER_WAY: WorkOrderStatus[] = [
  "open",
  "assigned",
  "in_progress",
  "waiting",
];
const ENDED: WorkOrderStatus[] = ["done", "closed", "cancelled"];
export const ORDERS_ON_PAGE = 50;

/** A step that the API knows and this page does not yet must not break the page. */
const workOrderDetailSchema = knownOrderSchema.extend({
  history: z.array(workOrderEventPublicSchema.extend({ what: z.string() })),
});
export type WorkOrder = z.infer<typeof workOrderDetailSchema>;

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
    assign: has("orders.assign"),
    close: has("orders.close"),
    complete: has("orders.complete"),
    id: user_id,
    note: has("comments.create"),
    pause: has("orders.pause"),
    photo: has("photos.attach"),
    start: has("orders.start"),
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

export interface People {
  /** Whether nobody is missing from the list. */
  all: boolean;
  list: WorkOrderAssigneePublic[];
}

/** The most that FastAPI gives at once. */
const PEOPLE = 1000;

/** The active members by name; null when the list could not be read. */
async function peopleOf(token: string, orgId: string): Promise<People | null> {
  try {
    const { count, data } = await orgRequest(
      token,
      orgId,
      paginatedResponseWorkOrderAssigneePublicSchema,
      (client) =>
        workordersListAssignees({ client, query: { size: PEOPLE } }).unwrap()
    );
    return { all: count <= data.length, list: data };
  } catch {
    return null;
  }
}

export function loadOrder(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const path = { order_id: safeId(id) };
    const who = meOf(token, orgId);
    const [me, people, order] = await Promise.all([
      who,
      who.then(({ assign }) => (assign ? peopleOf(token, orgId) : null)),
      orgRequest(token, orgId, workOrderDetailSchema, (client) =>
        workordersGetOrder({ client, path }).unwrap()
      ),
    ]);
    return { me, order, people };
  });
}

/** FastAPI's words for a tick from before the order was opened again. */
const OPENED_AGAIN =
  "The work order was opened again meanwhile. Read it before you tick";

/** FastAPI's words when the order moved on meanwhile (`service.py`). */
const MOVED_ON = new Set([
  "The work order cannot make that change",
  "Work order changed. Reload before editing",
  "Work order is locked",
]);

function change(
  form: keyof typeof WORK_SUBJECT,
  run: (client: ClientInstance, path: { order_id: string }) => Promise<unknown>,
  /** What the answer shows was not kept, though FastAPI refused nothing. */
  notKept: (order: WorkOrder) => string | null = () => null
) {
  return (token: string, slug: string, id: string): Promise<ActionResult> =>
    write(token, slug, WORK_CONFLICT, async (orgId) => {
      const path = { order_id: safeId(id) };
      try {
        const order = await orgRequest(
          token,
          orgId,
          workOrderDetailSchema,
          (client) => run(client, path)
        );
        const message = notKept(order);
        if (message) return { kind: "conflict", message };
      } catch (error) {
        if (error instanceof OpsApiError && MOVED_ON.has(error.detail ?? "")) {
          return { kind: "conflict", message: WORK_CONFLICT };
        }
        if (error instanceof OpsApiError && error.detail === OPENED_AGAIN) {
          return { kind: "conflict", message: TICK_NOT_KEPT };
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
  // No `occurred_at`: Ops never holds a tick back, so the server's time counts.
  check: ({ check, done, opening, request }) =>
    change(
      "work-check",
      (client, path) =>
        workordersUpdateCheck({
          body: { done, opening },
          client,
          headers: onceHeaders(request),
          path: { ...path, check_id: safeId(check) },
        }).unwrap(),
      ({ checks }) => {
        const now = checks.find(({ id }) => id === check);
        return now && (now.done_at !== null) === done ? null : TICK_NOT_KEPT;
      }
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
  give: ({ person, version }) =>
    change("work-give", async (client, path) => {
      try {
        return await workordersAssignOrder({
          body: { assigned_to: person, version },
          client,
          path,
        }).unwrap();
      } catch (error) {
        // 404 is the person. A second send after no answer finds a newer version.
        if (error instanceof OpsApiError && REFUSED_GIVE.has(error.status)) {
          throw new OpsApiError(409, GIVE_CONFLICT);
        }
        throw error;
      }
    }),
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
  take: ({ request, version }) =>
    change("work-take", (client, path) =>
      workordersTakeOrder({
        body: { version },
        client,
        headers: onceHeaders(request),
        path,
      }).unwrap()
    ),
};
