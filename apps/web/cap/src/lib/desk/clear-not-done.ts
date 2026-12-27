import "server-only";
import { cookies } from "next/headers";
import {
  answerNotes,
  NOT_DONE_COOKIE,
  NOT_DONE_OPTIONS,
  NOT_DONE_SECONDS,
  notDoneNote,
} from "./not-done";

/**
 * After a server action that was done, the notice of an earlier refusal goes. One about
 * a warning stays: only the next call about that warning (`app/desk/api`) answers it.
 */
export async function clearNotDone() {
  const store = await cookies();
  const kept = store.get(NOT_DONE_COOKIE)?.value;
  const done = notDoneNote("", new Date());
  if (!(kept && done)) return;
  const left = answerNotes(kept, done);
  if (left === kept) return;
  store.set(NOT_DONE_COOKIE, left, {
    ...NOT_DONE_OPTIONS,
    maxAge: left ? NOT_DONE_SECONDS : 0,
  });
}
