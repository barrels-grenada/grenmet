import type { ClientInstance } from "@barrelsgd/api-client";
import {
  purchaseDetailSchema,
  purchaseSettingsSchema,
  storesApprovePurchaseOrder,
  storesCreatePurchaseOrder,
  storesRejectPurchaseOrder,
  storesReturnPurchaseOrder,
  storesSetPurchaseSettings,
  storesSubmitPurchaseOrder,
  storesUpdatePurchaseOrder,
  storesWithdrawPurchaseOrder,
} from "@barrelsgd/api-client";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError } from "@/lib/api";
import { keptTextPage } from "@/lib/kept-text";
import { refusal, write } from "@/lib/org-calls";
import type { PurchaseReader } from "@/lib/purchase/data";
import { orderId, purchaseReader } from "@/lib/purchase/data";
import {
  createInput,
  editInput,
  money,
  orderInputs,
  policyInput,
} from "@/lib/purchase/inputs";
import {
  purchaseFormPage,
  UNKNOWN_DRAFT,
  UNKNOWN_ORDER,
  UNKNOWN_POLICY,
} from "@/lib/purchase/pages";
import { statuses, termsOf } from "@/lib/purchase/words";

const LABELS: Record<string, string> = {
  supplier: "Supplier",
  budget_reference: "Budget reference",
  budget_year: "Budget year",
  asset_id: "Asset",
  source: "Requisition and line",
  amount: "Total",
  currency: "Currency",
  reason: "Reason",
  levels: "Your approval levels",
};
const PROCESSING =
  "A request with this key is still being processed; retry shortly";
const CHANGED =
  "The order changed after you opened it. Check the current values.";
const POLICY_CHANGED =
  "The approval levels changed. Compare your levels with the current ones.";

async function actionHeaders(
  key: string,
  body: unknown,
  id: string,
  action: string
) {
  // One page request ID plus one validated payload. Plain posts and script retries agree.
  const bytes = new TextEncoder().encode(JSON.stringify([id, action, body]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return {
    "Idempotency-Key": `${key}.${btoa(String.fromCharCode(...new Uint8Array(hash)))}`,
  };
}

async function changed(
  api: PurchaseReader,
  id: string,
  action: string,
  version: number | undefined,
  error: OpsApiError
): Promise<ActionResult> {
  try {
    const current = await api.order(id);
    if (current.version === version)
      return refusal(error, "The order could not be changed.");
    return {
      kind: "conflict",
      message: CHANGED,
      again: {
        seen:
          action === "save" && current.can_edit
            ? String(current.version)
            : undefined,
        now: [
          ...termsOf(current),
          { label: "State", text: statuses[current.status] },
          { label: "Asset", text: "Linked asset" },
          { label: "Requisition", text: "Linked requisition" },
          {
            label: "Approval",
            text:
              current.step === null
                ? "No step waiting"
                : `Round ${current.round}, step ${current.step}`,
          },
        ],
      },
    };
  } catch {
    return {
      kind: "conflict",
      message: "The change was refused. Could not read the current order.",
    };
  }
}

function orderRefusal(
  api: PurchaseReader,
  id: string,
  action: string,
  body: object,
  error: unknown
): ActionResult | Promise<ActionResult> {
  if (!(error instanceof OpsApiError)) throw error;
  if (error.status === 404) return { kind: "not-found" };
  if (error.status !== 409) throw error;
  if (error.detail === PROCESSING)
    return { kind: "unsure", message: UNKNOWN_ORDER };
  if (id === "new") return refusal(error, "The draft could not be saved.");
  const version =
    "version" in body && typeof body.version === "number"
      ? body.version
      : undefined;
  return changed(api, id, action, version, error);
}

type Policy = z.output<typeof policyInput>;
async function setLevels(
  api: PurchaseReader,
  body: Policy,
  root: string
): Promise<ActionResult> {
  try {
    await api.read(purchaseSettingsSchema, (client) =>
      storesSetPurchaseSettings({ client, body }).unwrap()
    );
  } catch (error) {
    if (error instanceof OpsApiError && error.status === 404)
      return { kind: "not-found" };
    if (!(error instanceof OpsApiError && error.status === 409)) throw error;
    const current = await api.levels(body.currency).catch(() => undefined);
    return {
      kind: "conflict",
      message:
        current === undefined
          ? "The save was refused. Could not read the current approval levels."
          : POLICY_CHANGED,
      again: {
        now: current?.levels.map((level, index) => ({
          label: `Level ${index + 1} · ${level.name}`,
          text: `${body.currency} ${money(level.minimum_minor)}`,
        })),
      },
    };
  }
  return {
    kind: "ok",
    to: `${root}/settings?currency=${body.currency}`,
    message: "Approval levels saved.",
  };
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string; action: string }> }
) {
  const { org, id, action } = await params;
  const page = purchaseFormPage(org, `purchase-orders/${id}/${action}`);
  if (!page) return new Response(null, { status: 404 });
  const back = page;
  const root = `/${encodeURIComponent(org)}/purchase-orders`;
  const policy = id === "settings";
  const orderUnknown = id === "new" ? UNKNOWN_DRAFT : UNKNOWN_ORDER;
  const unknown = policy ? UNKNOWN_POLICY : orderUnknown;
  function save<S extends z.ZodType>(
    schema: S,
    send: (api: PurchaseReader, input: z.output<S>) => Promise<ActionResult>
  ) {
    const policyBack = (raw: unknown) => {
      const currency = (raw as Partial<Policy> | null)?.currency;
      return currency
        ? `${back}?currency=${encodeURIComponent(currency)}`
        : back;
    };
    return handleAction(
      request,
      params,
      schema,
      policy ? "purchase-policy-save" : "purchase-save",
      (token, slug, input) =>
        write(token, slug, "This change was refused.", (orgId) =>
          send(purchaseReader(token, orgId), input)
        ).then((result) =>
          result.kind === "unsure" ? { ...result, message: unknown } : result
        ),
      back,
      undefined,
      keptTextPage(
        policy ? policyBack : back,
        (name) => (Object.hasOwn(LABELS, name) ? LABELS[name] : undefined),
        policy
          ? undefined
          : {
              post: new URL(request.url).pathname,
              read: id === "new" ? root : `${root}/${id}`,
            }
      )
    );
  }
  function order<
    B extends object,
    S extends z.ZodType<{ key: string; body: B }>,
  >(
    schema: S,
    send: (
      client: ClientInstance,
      body: z.output<S>["body"],
      headers: { "Idempotency-Key": string }
    ) => Promise<unknown>
  ) {
    return save(schema, async (api, { key, body }) => {
      try {
        const headers = await actionHeaders(key, body, id, action);
        const current = await api.read(purchaseDetailSchema, (client) =>
          send(client, body, headers)
        );
        return {
          kind: "ok",
          message: "Order saved.",
          to: `${root}/${current.id}`,
        };
      } catch (error) {
        return orderRefusal(api, id, action, body, error);
      }
    });
  }

  if (policy)
    return save(policyInput, (api, body) => setLevels(api, body, root));
  if (id === "new")
    return order(createInput, (client, body, headers) =>
      storesCreatePurchaseOrder({ client, body, headers }).unwrap()
    );
  const path = () => orderId(id);
  const commands = {
    save: () =>
      order(editInput, (client, body, headers) =>
        storesUpdatePurchaseOrder({
          client,
          body,
          headers,
          path: path(),
        }).unwrap()
      ),
    approve: () =>
      order(orderInputs.approve, (client, body, headers) =>
        storesApprovePurchaseOrder({
          client,
          body,
          headers,
          path: path(),
        }).unwrap()
      ),
    return: () =>
      order(orderInputs.return, (client, body, headers) =>
        storesReturnPurchaseOrder({
          client,
          body,
          headers,
          path: path(),
        }).unwrap()
      ),
    reject: () =>
      order(orderInputs.reject, (client, body, headers) =>
        storesRejectPurchaseOrder({
          client,
          body,
          headers,
          path: path(),
        }).unwrap()
      ),
    withdraw: () =>
      order(orderInputs.withdraw, (client, body, headers) =>
        storesWithdrawPurchaseOrder({
          client,
          body,
          headers,
          path: path(),
        }).unwrap()
      ),
    submit: () =>
      order(orderInputs.submit, (client, body, headers) =>
        storesSubmitPurchaseOrder({
          client,
          body,
          headers,
          path: path(),
        }).unwrap()
      ),
  };
  return commands[action as keyof typeof commands]();
}
