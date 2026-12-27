import "server-only";
import { cookies } from "next/headers";
import { isWarningNote, NOT_DONE_COOKIE, NOT_DONE_OPTIONS } from "./not-done";

/**
 * After a server action that was done, the notice of an earlier refusal goes. One about
 * a warning stays: only the next step on a warning (`app/desk/api`) answers that.
 */
export async function clearNotDone() {
  const store = await cookies();
  const note = store.get(NOT_DONE_COOKIE)?.value;
  if (!note || isWarningNote(note)) return;
  store.set(NOT_DONE_COOKIE, "", { ...NOT_DONE_OPTIONS, maxAge: 0 });
}
