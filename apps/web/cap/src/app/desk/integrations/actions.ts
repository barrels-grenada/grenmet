"use server";

import type {
  CapWebhookCreated,
  CapWebhookPublic,
} from "@barrelsgd/api-client";
import {
  capWebhookCreateSchema,
  capWebhookUpdateSchema,
} from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import { failedAction, runDeskAction } from "@/lib/desk/actions";
import { createCapWebhook, updateCapWebhook } from "@/lib/desk/admin-writes";
import { describeDeskError } from "@/lib/desk/errors";
import { parseUuid } from "@/lib/desk/uuid";

/**
 * Each action checks the gate and `cap.webhooks.manage` here (a server action
 * is a public POST endpoint), then FastAPI checks the same key again.
 * The create result is the only place the signing secret ever reaches the browser.
 */
export async function createWebhook(
  input: unknown,
  account: string | null
): Promise<DeskActionResult<CapWebhookCreated>> {
  const parsed = capWebhookCreateSchema.safeParse(input);
  if (!parsed.success)
    return failedAction(validationError(parsed.error.issues));
  const result = await runDeskAction("webhooksManage", account, (token) =>
    createCapWebhook(token, parsed.data)
  );
  return result;
}

export async function updateWebhook(
  webhookId: unknown,
  input: unknown,
  account: string | null
): Promise<DeskActionResult<CapWebhookPublic>> {
  const id = parseUuid(webhookId);
  if (!id) return failedAction(badId());
  const parsed = capWebhookUpdateSchema.safeParse(input);
  if (!parsed.success)
    return failedAction(validationError(parsed.error.issues));
  const result = await runDeskAction("webhooksManage", account, (token) =>
    updateCapWebhook(token, id, parsed.data)
  );
  return result;
}

function badId() {
  return describeDeskError({
    data: { detail: "The webhook ID is not a valid ID." },
    status: 422,
  });
}

function validationError(
  issues: readonly { message: string; path: PropertyKey[] }[]
) {
  return describeDeskError({
    data: {
      detail: issues.map((issue) => {
        const where = issue.path.map(String).join(" › ");
        return where ? `${where}: ${issue.message}` : issue.message;
      }),
    },
    status: 422,
  });
}
