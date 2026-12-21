"use server";

import type { CapDisseminationEntryPublic } from "@barrelsgd/api-client";
import { capDisseminationCreateSchema } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import { failedAction, runDeskAction } from "@/lib/desk/actions";
import { recordCapDissemination } from "@/lib/desk/admin-writes";
import { describeDeskError } from "@/lib/desk/errors";
import { parseUuid } from "@/lib/desk/uuid";

/** Room for a phone whose clock runs a little fast ("Use time now"). */
const CLOCK_SLACK_MS = 5 * 60_000;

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
 * again and refuses an alert that was never published.
 */
export async function recordDissemination(
  alertId: unknown,
  input: unknown
): Promise<DeskActionResult<CapDisseminationEntryPublic>> {
  const id = parseUuid(alertId);
  const parsed = capDisseminationCreateSchema.safeParse(input);
  if (!(id && parsed.success)) {
    return refused(
      "Choose a channel and a time in Grenada time, then try again."
    );
  }
  // An entry cannot be corrected, so a mistyped date is stopped here.
  if (Date.parse(parsed.data.disseminated_at) > Date.now() + CLOCK_SLACK_MS) {
    return refused("That time is in the future. Check the date and time.");
  }
  return await runDeskAction("disseminationRecord", (token) =>
    recordCapDissemination(token, id, parsed.data)
  );
}
