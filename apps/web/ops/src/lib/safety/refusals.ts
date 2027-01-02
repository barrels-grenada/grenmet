import { ResponseError } from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError } from "@/lib/api";
import { ONCE_REASONS } from "@/lib/once";

const FORBIDDEN =
  "Your role does not allow this. Nothing was changed. Ask the safety manager or an administrator.";
const CONFLICT =
  "The issue cannot take this change now. Reload the page to see where it stands.";
const INVALID = "The server did not accept this. Check the fields.";
export const CHANGED =
  "Somebody else changed this while you had it open, so nothing was saved. Open the issue again and read it before you decide.";
export const CHANGED_TEXT =
  "Somebody else changed this while you had it open, so nothing was saved. What you entered is still here. Below is what the issue says now where it differs. Add what should stay, then save again: your version then replaces it.";
export const CHANGED_RISK =
  "Somebody else changed the risk or the step while you had this open, so nothing was saved. What you entered is still here. Below is the risk as it stands now. Record yours again if it is still right.";
export const CLOSED = "This issue is closed. Open it again to change it.";
export const NOT_DRAFT =
  "The investigation was sent for approval or decided while you had it open, so it cannot be changed now and nothing was saved.";
/** FastAPI's words when the record moved between our read and the write. */
export const API_CHANGED =
  "This record has changed. Read it again before saving.";
export const API_GRID_CHANGED =
  "The risk grid has changed: this square has another level now";
export const API_GRID_WORDS =
  "The risk grid has changed. Read it again before assessing.";
export const ACTION_LOCKED =
  "This action is marked as done, so it cannot be changed. Open it again to change it.";
export const GRID_CHANGED =
  "The risk grid was changed while you had it open, so this square has another level now and nothing was saved. Look at the grid as it is now and choose once more.";
export const GRID_WORDS_CHANGED =
  "The words or levels of the risk grid were changed while you had it open, so nothing was saved. Look at the grid as it is now and choose once more.";
export const UNSURE =
  "We could not confirm whether this was saved. Open the issue again and check before you retry.";
export const GONE = "This issue was not found. It may have been removed.";

/** FastAPI's reasons in the words of these screens. An unknown one gets the general sentence. */
const REASONS: Record<string, string> = {
  ...ONCE_REASONS,
  [API_CHANGED]: CHANGED,
  "This case is closed; reopen it to change it": CLOSED,
  "The case was reopened: assess the residual risk again before closing":
    "The issue was opened again, so assess the risk after the measures once more before you close it.",
  "The risk was assessed again since: assess the residual risk again before closing":
    "The risk was assessed again since, so assess the risk after the measures once more before you close it.",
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
  "The time it happened cannot be in the future":
    "The time it happened cannot be in the future. Correct it, or leave it blank.",
  "A risk is accepted by someone other than the person who assessed it":
    "You assessed this risk, so somebody else must accept it.",
  "The owner must be an active member":
    "That person is not an active member of the organisation. Choose somebody else.",
  "This action is marked done or verified: open it again first": ACTION_LOCKED,
  "It is not recorded who marked this action done: open it again first":
    "Nobody recorded who marked this action as done, so it cannot be checked. Open it again first.",
  "An action is verified by someone who never marked it done or owned it when it was":
    "You did this action or were responsible for it, so somebody else must check it.",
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
        return { kind: "failed", message: GONE, refused: true };
      case 409:
        return { kind: "conflict", message: why ?? CONFLICT };
      case 400:
      case 422:
        return { kind: "failed", message: why ?? INVALID, refused: true };
      default:
    }
  }
  return { kind: "unsure", message: UNSURE };
}
