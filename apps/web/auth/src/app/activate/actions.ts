"use server";
import { confirmActivation } from "@/lib/modern-auth";
import {
  MIN_PASSWORD_LENGTH,
  SETUP_PASSWORD_LENGTH,
} from "@/lib/password-strength";
import { reportError } from "@/lib/report-error";
import { isAuthApiError } from "@/lib/session";

export async function activateAccount(
  _state: { message: string; done: boolean },
  form: FormData
) {
  const token = String(form.get("token") ?? "");
  const password = String(form.get("password") ?? "");
  const minimum =
    form.get("purpose") === "sign-in-setup"
      ? SETUP_PASSWORD_LENGTH
      : MIN_PASSWORD_LENGTH;
  if (!token || password.length < minimum || password.length > 128)
    return {
      message: `Use a password of ${minimum} to 128 characters.`,
      done: false,
    };
  try {
    const result = await confirmActivation({ token, new_password: password });
    return { message: result.message, done: true };
  } catch (error) {
    reportError(error, "auth-activation");
    return {
      message: isAuthApiError(error)
        ? error.detail
        : "Unable to activate your account. Try again or contact your administrator.",
      done: false,
    };
  }
}
