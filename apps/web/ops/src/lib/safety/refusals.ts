import { ResponseError } from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError } from "@/lib/api";

const FORBIDDEN =
  "Your role does not allow this. Nothing was changed. Ask the safety manager or an administrator.";
const CONFLICT =
  "The issue cannot take this change now. Reload the page to see where it stands.";
const INVALID = "The server did not accept this. Check the fields.";
export const CHANGED =
  "Somebody else changed this while you had it open, so nothing was saved. Open the issue again to see their change, then add yours.";
export const ACTION_LOCKED =
  "This action is marked as done, so it cannot be changed. Open it again to change it.";
export const GRID_CHANGED =
  "The risk grid was changed while you had it open, so this square has another level now and nothing was saved. Open the issue again, look at the new grid and choose once more.";
export const UNSURE =
  "We could not confirm whether this was saved. Open the issue again and check before you retry.";
export const GONE = "This issue was not found. It may have been removed.";

/** FastAPI's reasons in the words of these screens. An unknown one gets the general sentence. */
const REASONS: Record<string, string> = {
  "This case is closed; reopen it to change it":
    "This issue is closed. Open it again to change it.",
  "The case was reopened: assess the residual risk again before closing":
    "The issue was opened again, so assess the risk after the measures once more before you close it.",
  "Assess the residual risk first, or close the case as no risk found":
    "Assess the risk after the measures first.",
  "The residual risk is intolerable: mitigate it and assess it again":
    "The risk is still intolerable. Lower it and assess it again.",
  "The tolerable residual risk must be accepted before the case closes":
    "Somebody with the right to accept risks must accept the risk that is left first.",
  "A risk above acceptable was assessed; this case cannot close as no risk found":
    "A risk above acceptable was assessed, so the issue cannot close as no risk found.",
  "Approve the investigation, or record that none is needed, before the actions stage":
    "The investigation must be approved, or recorded as not needed, before the corrective actions.",
  "Only the latest residual assessment can be accepted":
    "The risk was assessed again. Open the issue again and read the new assessment first.",
  "This risk is already accepted": "This risk is already accepted.",
  "A risk is accepted by someone other than the person who assessed it":
    "You assessed this risk, so somebody else must accept it.",
  "The owner must be an active member":
    "That person is not an active member of the organisation. Choose somebody else.",
  "A verified action must be sent back to open first":
    "This action is checked and locked. Open it again to change it.",
  "An action is verified by someone other than its owner":
    "You are responsible for this action, so somebody else must check it.",
  "The investigation is awaiting approval and cannot change":
    "The investigation is waiting for approval and cannot change now.",
  "The investigation is decided and read-only; reopen the case to change it":
    "The investigation is decided. It changes only when the issue is closed and opened again.",
  "An investigation is reviewed by someone who did not create, edit or submit it":
    "You wrote or sent part of this investigation, so somebody else must decide on it.",
  "Someone who created, edited or submitted the investigation cannot waive it":
    "You wrote part of this investigation, so somebody else must decide that none is needed.",
  "The draft already holds investigation content, so it cannot be waived; approve it instead":
    "The investigation already has content. Finish it and send it for approval instead.",
  "A contributing factor is not on this programme's active list":
    "One of the ticked factors is no longer on the list. Open the issue again and choose once more.",
  "The source record is not available to you":
    "You cannot see the incident this issue comes from, so it cannot be linked.",
  "That likelihood or severity is not on the grid":
    "The risk grid was changed. Open the issue again and choose once more.",
};

const UNCHECKED = /^\d+ corrective action\(s\) are not verified yet$/u;

function reason(detail: string | undefined): string | undefined {
  if (!detail) return;
  if (UNCHECKED.test(detail))
    return "Some corrective actions are not checked yet.";
  return Object.hasOwn(REASONS, detail) ? REASONS[detail] : undefined;
}

/** True when FastAPI answered with a refusal, so nothing was written. */
export function refused(error: unknown): boolean {
  return (
    (error instanceof OpsApiError || error instanceof ResponseError) &&
    error.status >= 400 &&
    error.status < 500
  );
}

/** A failed write in plain words; never claims "not saved" when that is unknown. */
export function refusal(error: unknown): ActionResult {
  if (error instanceof OpsApiError || error instanceof ResponseError) {
    const why = reason(error instanceof OpsApiError ? error.detail : undefined);
    switch (error.status) {
      case 401:
        return { kind: "signed-out" };
      case 403:
        return { kind: "forbidden", message: why ?? FORBIDDEN };
      case 404:
        return { kind: "failed", message: GONE };
      case 409:
        return { kind: "conflict", message: why ?? CONFLICT };
      case 400:
      case 422:
        return { kind: "failed", message: why ?? INVALID };
      default:
    }
  }
  return { kind: "failed", message: UNSURE };
}
