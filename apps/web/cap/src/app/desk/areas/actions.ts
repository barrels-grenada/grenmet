"use server";

import type { CapPredefinedAreaPublic } from "@barrelsgd/api-client";
import { capPredefinedAreaCreateSchema } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import { failedAction, runDeskAction } from "@/lib/desk/actions";
import { createPredefinedArea } from "@/lib/desk/admin-writes";
import { describeInvalidInput } from "@/lib/desk/errors";

/** Saves a reusable area. Needs cap.areas.manage, checked here and by FastAPI. */
export async function savePredefinedArea(
  input: unknown
): Promise<DeskActionResult<CapPredefinedAreaPublic>> {
  const parsed = capPredefinedAreaCreateSchema.safeParse(input);
  if (!parsed.success) {
    return failedAction(describeInvalidInput(parsed.error.issues));
  }
  const result = await runDeskAction("areasManage", (token) =>
    createPredefinedArea(token, parsed.data)
  );
  return result;
}
