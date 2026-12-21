"use server";

import type { CapDisseminationEntryPublic } from "@barrelsgd/api-client";
import { capDisseminationCreateSchema } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import { failedAction, runDeskAction } from "@/lib/desk/actions";
import { recordCapDissemination } from "@/lib/desk/admin-writes";
import { describeDeskError } from "@/lib/desk/errors";
import { parseUuid } from "@/lib/desk/uuid";

/**
 * Records one call, radio message or other contact that told someone about a
 * published warning. The gate and `cap.dissemination.record` are checked here
 * (a server action is a public POST endpoint), then FastAPI checks the same key
 * again and refuses an alert that was never published.
 */
export async function recordDissemination(
  alertId: unknown,
  input: unknown
): Promise<DeskActionResult<CapDisseminationEntryPublic>> {
  const id = parseUuid(alertId);
  const parsed = capDisseminationCreateSchema.safeParse(input);
  if (!(id && parsed.success)) {
    return failedAction(
      describeDeskError({
        data: {
          detail: "Validation error",
          errors: [
            {
              loc: [],
              msg: "Choose a channel and a time in Grenada time, then try again.",
            },
          ],
        },
        status: 422,
      })
    );
  }
  return await runDeskAction("disseminationRecord", (token) =>
    recordCapDissemination(token, id, parsed.data)
  );
}
