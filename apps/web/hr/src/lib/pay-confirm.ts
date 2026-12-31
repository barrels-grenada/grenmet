import "server-only";

import {
  confirmStepUp,
  parseStepUpCode,
  STEP_UP_MESSAGES,
} from "@/lib/hr-step-up";
import { formText } from "@/lib/organisation-action";
import type { SetupFormState } from "@/lib/setup-form-state";

/** The form then asks for the code where it is, so that nothing typed is lost. */
export const CONFIRM_AGAIN: SetupFormState = {
  code: true,
  message:
    "Not saved: your confirmation has run out. Enter a new code below and press the button again. To use a passkey, open Pay rates in another tab and confirm there, then press the button here again with the code left empty.",
  status: "error",
};

/** Checks the code that was typed into such a form, if any: null when the form may go on. */
export async function confirmTyped(
  token: string,
  data: FormData
): Promise<SetupFormState | null> {
  const typed = formText(data, "step_up_code");
  if (!typed) {
    return null;
  }
  // Its own name: a table has a code too.
  const answer = new FormData();
  answer.set("code", typed);
  const code = parseStepUpCode(answer);
  const result = code
    ? await confirmStepUp(token, code, "view_pay")
    : "malformed";
  return result === "verified"
    ? null
    : { ...CONFIRM_AGAIN, message: STEP_UP_MESSAGES[result] };
}
