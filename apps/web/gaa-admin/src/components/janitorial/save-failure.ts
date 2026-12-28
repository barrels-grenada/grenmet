import { ZodError } from "zod";
import type { TwoStepProblem } from "@/components/users/superuser-action-error";
import {
  isRefusal,
  isStepUpRequired,
  notKnownMessage,
  twoStepProblem,
} from "@/components/users/superuser-action-error";
import { errorMessage } from "./api";

/** Found on the screen before anything was sent, and said as it is. */
export class SaveProblem extends Error {
  override name = "SaveProblem";
}

export type SaveFailure =
  | { kind: "code" }
  | { kind: "two-step"; problem: TwoStepProblem }
  /** `maybeSaved`: nobody knows whether it was stored, so load the page again. */
  | { kind: "message"; maybeSaved: boolean; message: string };

/**
 * How a save or removal ended. Only a clear refusal means that nothing was stored: an
 * answer can get lost, and the server can fail, after it was. `what` names the change
 * ("the new shift was saved"), `fallback` is for a refusal without words.
 */
export function saveFailure(
  error: unknown,
  { fallback, what }: { fallback: string; what: string }
): SaveFailure {
  const said = (message: string, maybeSaved = false): SaveFailure => ({
    kind: "message",
    maybeSaved,
    message,
  });
  if (error instanceof SaveProblem) return said(error.message);
  const problem = twoStepProblem(error);
  if (problem) return { kind: "two-step", problem };
  if (isStepUpRequired(error)) return { kind: "code" };
  // A ZodError is the check of what is sent: it stopped it before it left.
  if (isRefusal(error) || error instanceof ZodError) {
    return said(errorMessage(error, fallback));
  }
  return said(notKnownMessage(what, "the list"), true);
}
