import { z } from "zod";
import { isUuid } from "@/lib/roles-form";

// The form that restores an account its owner closed (#5140). The API owns the rules;
// this reads the fields and keeps what was typed when it refuses.

export interface RestoreValues {
  email: string;
  removeAuthenticator: boolean;
}

export interface RestoreState {
  attempt: number;
  message: string | null;
  stepUp: boolean;
  values: RestoreValues;
}

export const EMPTY_RESTORE: RestoreState = {
  attempt: 0,
  message: null,
  stepUp: false,
  values: { email: "", removeAuthenticator: false },
};

/** What a refusal means here. Any other status keeps the general wording. */
export const RESTORE_REFUSED: Record<number, string> = {
  403: "Nothing was changed. Only a superuser who signed in with an authenticator can restore an account.",
  409: "Nothing was changed. Somebody else may have restored or erased this account meanwhile, or another account uses the new address. Reload the page to check.",
};

/** Only a code: a superuser's passkey does not count here. */
export const RESTORE_STEP_UP_MESSAGE =
  "Nothing was changed yet. Confirm it's you with a code from your authenticator, then press Restore account again.";

/** The administrator's own sign-in ended: said on the page, so nothing typed is lost. */
export const SIGNED_OUT_MESSAGE =
  "The account was not restored: your own sign-in has ended. Sign in again in another tab, then press Restore account here.";

const EMAIL = z.email();

export interface RestoreChoices {
  email?: string;
  remove_authenticator?: true;
  /** The closing the form was drawn for: the API refuses when it has ended. */
  restore_closure_id: string;
}

type Parsed =
  | {
      choices: RestoreChoices;
      ok: true;
      values: RestoreValues;
    }
  | { message: string; ok: false; values: RestoreValues };

export function parseRestore(formData: FormData): Parsed {
  const typed = formData.get("email");
  const email = typeof typed === "string" ? typed.trim() : "";
  const values = {
    email,
    removeAuthenticator: formData.get("remove_authenticator") === "yes",
  };
  const closureId = formData.get("closure_id");
  if (typeof closureId !== "string" || !isUuid(closureId)) {
    return {
      message: "The account was not restored. Reload the page and try again.",
      ok: false,
      values,
    };
  }
  if (email && !EMAIL.safeParse(email).success) {
    return {
      message: "That is not an email address. Correct it or leave it empty.",
      ok: false,
      values,
    };
  }
  return {
    choices: {
      restore_closure_id: closureId,
      ...(email ? { email } : {}),
      ...(values.removeAuthenticator ? { remove_authenticator: true } : {}),
    },
    ok: true,
    values,
  };
}

export function nextRestoreState(
  previous: RestoreState,
  values: RestoreValues,
  message: string,
  stepUp = false
): RestoreState {
  return { attempt: previous.attempt + 1, message, stepUp, values };
}
