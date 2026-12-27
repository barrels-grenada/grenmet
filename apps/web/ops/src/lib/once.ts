/**
 * A form that makes a record carries a hidden `request` id, sent as the API's
 * `Idempotency-Key` (ADR-0026): the same form sent twice makes one record.
 */
import { z } from "zod";

/** Said when no clear answer came back to such a form. */
export const SEND_AGAIN =
  "We could not confirm whether this was saved. Your text is still here. Send it again without changing it: it will not be saved twice.";

export const SAVED_ALREADY =
  "This was saved already, with what you sent the first time. Look for it in a new tab and change it there.";
const STILL_SAVING =
  "Your first try is still being saved. Wait a moment, then send it again.";

/** FastAPI's words (`src/idempotency.py`) and ours. */
export const ONCE_REASONS: Record<string, string> = {
  "This Idempotency-Key was already used with a different request":
    SAVED_ALREADY,
  "A request with this key is still being processed; retry shortly":
    STILL_SAVING,
};

/** Said when a form comes without what the page put in it. */
export const STALE_FORM = "Reload the page and try again.";

/** Who opened the page (`WriterField`). `handleAction` checks that it is still them, but
 * only when it is there: a form about a person or a decision must not go in without it. */
export const writer = z.uuid(STALE_FORM);

export const requestId = z.uuid(STALE_FORM).optional();

/** The header for a generated operation; none for a form without an id. */
export function onceHeaders(id: string | undefined) {
  return id ? { "Idempotency-Key": id } : undefined;
}
