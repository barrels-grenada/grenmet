import { z } from "zod";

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
  409: "The account was not restored. Another account may use the new address, or this one was restored or erased meanwhile. Reload the page to check.",
};

const EMAIL = z.email();

type Parsed =
  | {
      choices: { email?: string; remove_authenticator?: true };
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
  if (email && !EMAIL.safeParse(email).success) {
    return {
      message: "That is not an email address. Correct it or leave it empty.",
      ok: false,
      values,
    };
  }
  return {
    choices: {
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
