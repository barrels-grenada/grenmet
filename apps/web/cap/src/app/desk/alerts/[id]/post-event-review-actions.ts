"use server";

import type { CapPostEventReviewPublic } from "@barrelsgd/api-client";
import { capPostEventReviewCreateSchema } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import {
  failedAction,
  runDeskAction,
  withRefusalTitle,
} from "@/lib/desk/actions";
import { recordCapPostEventReview } from "@/lib/desk/admin-writes";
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
 * Adds one review note to a closed warning: what went well and what to change.
 * The gate and `cap.postevent.record` are checked here (a server action is a
 * public POST endpoint), then FastAPI checks the same key again and refuses a
 * blank note or a warning that is not yet expired or cancelled.
 */
export async function recordPostEventReview(
  alertId: unknown,
  input: unknown,
  account: string | null
): Promise<DeskActionResult<CapPostEventReviewPublic>> {
  const id = parseUuid(alertId);
  const parsed = capPostEventReviewCreateSchema.safeParse(input);
  if (!(id && parsed.success)) {
    return refused("Write the note first, up to 4,000 characters.");
  }
  return withRefusalTitle(
    await runDeskAction("postEventRecord", account, (token) =>
      recordCapPostEventReview(token, id, parsed.data)
    ),
    "The note could not be saved."
  );
}
