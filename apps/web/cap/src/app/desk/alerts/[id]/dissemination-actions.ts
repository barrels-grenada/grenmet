"use server";

import type { CapDisseminationEntryPublic } from "@barrelsgd/api-client";
import { capDisseminationCreateSchema } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import {
  failedAction,
  runDeskAction,
  withRefusalTitle,
} from "@/lib/desk/actions";
import { recordCapDissemination } from "@/lib/desk/admin-writes";
import { describeDeskError } from "@/lib/desk/errors";
import { parseUuid } from "@/lib/desk/uuid";

function refused(msg: string) {
  return failedAction(
    describeDeskError({
      data: { detail: "Validation error", errors: [{ loc: [], msg }] },
      status: 422,
    })
  );
}

/**
 * Records one call, radio message or other contact that told someone about a
 * published warning. The gate and `cap.dissemination.record` are checked here
 * (a server action is a public POST endpoint), then FastAPI checks the same key
 * again and refuses an alert that was never published, or a time that is in the
 * future or before the warning was published.
 */
export async function recordDissemination(
  alertId: unknown,
  input: unknown,
  account: string | null
): Promise<DeskActionResult<CapDisseminationEntryPublic>> {
  const id = parseUuid(alertId);
  const parsed = capDisseminationCreateSchema.safeParse(input);
  if (!(id && parsed.success)) {
    return refused(
      "Choose a channel and a time in Grenada time, then try again."
    );
  }
  return withRefusalTitle(
    await runDeskAction("disseminationRecord", account, (token) =>
      recordCapDissemination(token, id, parsed.data)
    ),
    "The entry could not be saved."
  );
}
