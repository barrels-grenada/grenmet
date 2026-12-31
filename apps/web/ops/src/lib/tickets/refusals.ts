import type { ActionResult } from "@/lib/actions";
import { OpsApiError } from "@/lib/api";
import { SAVED_ALREADY, STILL_SAVING } from "@/lib/once";

const CHANGED =
  "Somebody changed this ticket after you opened it, so nothing was saved. Look at it as it is now before you decide.";
const TICKET_UNSURE =
  "We could not confirm whether this was saved. Look at the ticket, or at the list of your tickets, before you send it again.";

/** FastAPI's words (`src/staff_tickets/service.py`) and ours. */
const REASONS: Record<string, string> = {
  "This form was already sent with other words": SAVED_ALREADY,
  "This form is still being saved. Try again in a moment.": STILL_SAVING,
  "The ticket is being changed. Try again in a moment.":
    "The ticket is being saved at this moment, so this was not done. Wait a moment, then send it again.",
  "Nobody handles this kind of ticket yet":
    "Nobody looks after that kind of ticket at the moment, so nothing was sent. Your text is still here: report it as another kind, or tell somebody directly.",
  "That person is not in the team of this ticket":
    "That person is no longer in the team, so nothing was saved. Choose somebody else.",
  "The ticket went to another team":
    "The ticket went to another team after you opened it, so your message was not sent. Look at the ticket as it is now, then write to that team.",
  "The ticket is closed":
    "The ticket was closed after you opened it, so your message was not sent.",
  "Closed more than 30 days ago. Report it as a new ticket.":
    "This ticket was closed more than 30 days ago. Report it as a new one.",
};

/** A failed write in plain words; never claims "not saved" when that is unknown. */
export function refusal(error: unknown): ActionResult {
  if (error instanceof OpsApiError) {
    const { detail = "", status } = error;
    switch (status) {
      case 401:
        return { kind: "signed-out" };
      case 403:
        return {
          kind: "forbidden",
          message:
            "Nothing was saved: this is not part of your role any more. The ticket may be with another team now.",
        };
      case 404:
        return {
          kind: "failed",
          refused: true,
          message:
            "Nothing was saved: you can no longer open this ticket. It may be with another team now.",
        };
      case 409:
        return {
          kind: "conflict",
          message: Object.hasOwn(REASONS, detail)
            ? (REASONS[detail] ?? CHANGED)
            : CHANGED,
        };
      case 422:
        return {
          kind: "failed",
          refused: true,
          message: "Nothing was saved. Check what you filled in.",
        };
      case 429:
        return {
          kind: "failed",
          refused: true,
          message:
            "You sent many in the last hour, so this one was not sent. Your text is still here. Wait a while, then send it again.",
        };
      default:
    }
  }
  return { kind: "unsure", message: TICKET_UNSURE };
}
