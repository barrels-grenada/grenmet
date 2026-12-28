/**
 * A form that makes a record carries a hidden `request` id, sent as the API's
 * `Idempotency-Key` (ADR-0026): the same form sent twice makes one record.
 */
import { z } from "zod";

/** Said when no clear answer came back to such a form. */
export const SEND_AGAIN =
  "We could not confirm whether this was saved. Your text is still here. If this form is less than 24 hours old, send it again without changing it. After that, check the page before sending it again.";

export const MISSING_NOTE_KEY =
  "Your text is still here. Open the request in a new tab and send it again from there.";

export const EXPIRED_NOTE_FORM =
  "Your text is still here. Check the notes first, then open the request again to send it.";

export const EXPIRED_ITEM_FORM =
  "Your text is still here. Check the found items list first, then open a fresh form to record this item.";

// Match the form age and clock-skew limits in FastAPI's requests routes.
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_FORM_CLOCK_SKEW_MS = 2 * 60 * 1000;

export function retryWindowEnded(openedAt: string): boolean {
  return Date.now() - Date.parse(openedAt) >= RETRY_WINDOW_MS;
}

export function canRetryForm(openedAt: string): boolean {
  const age = Date.now() - Date.parse(openedAt);
  return age >= -MAX_FORM_CLOCK_SKEW_MS && age < RETRY_WINDOW_MS;
}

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
  "This note form is too old. Check the notes first, then open the request again to send it":
    EXPIRED_NOTE_FORM,
  "Check the found items list first, then open a fresh form to record this item":
    EXPIRED_ITEM_FORM,
};

/** Said when a form comes without what the page put in it. */
export const STALE_FORM = "Reload the page and try again.";

/** Who opened the page (`WriterField`). `handleAction` requires the signed-in writer. */
export const writer = z.uuid(STALE_FORM);

export const requestId = z.uuid(STALE_FORM).optional();

/** The header for a generated operation; none for a form without an id. */
export function onceHeaders(id: string | undefined) {
  return id ? { "Idempotency-Key": id } : undefined;
}
