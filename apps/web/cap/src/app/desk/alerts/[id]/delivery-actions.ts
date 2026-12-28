"use server";

import type { CapDeliveryChannelPublic } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import { failedAction, runDeskAction } from "@/lib/desk/actions";
import { retryCapDelivery } from "@/lib/desk/admin-writes";
import { describeDeskError } from "@/lib/desk/errors";
import { parseUuid } from "@/lib/desk/uuid";

/**
 * The channels that run as jobs; the only ones that can be retried. Same list
 * as the API's `JOB_CHANNELS` plus `WIS2_CHANNEL` (`src/cap/delivery.py`).
 */
const RETRYABLE = new Set([
  "email",
  "push",
  "webhooks",
  "social",
  "map",
  "wis2box",
]);

/**
 * Retry one failed delivery channel. The gate and `cap.delivery.retry` are
 * checked here (a server action is a public POST endpoint), then FastAPI
 * checks the key again and refuses with 409 unless the channel failed.
 */
export async function retryDelivery(
  alertId: unknown,
  channel: unknown,
  account: string | null
): Promise<DeskActionResult<CapDeliveryChannelPublic>> {
  const id = parseUuid(alertId);
  if (!id || typeof channel !== "string" || !RETRYABLE.has(channel)) {
    return failedAction(
      describeDeskError({
        data: { detail: "That delivery channel cannot be retried." },
        status: 422,
      })
    );
  }
  return await runDeskAction("deliveryRetry", account, (token) =>
    retryCapDelivery(token, id, channel)
  );
}
