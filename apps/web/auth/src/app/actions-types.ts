export interface SignInState {
  /** The account is closed and can still be restored: offer the way back (#5140). */
  closed?: boolean;
  email: string;
  error: string | null;
  // What the form should offer next: the authenticator step.
  next: "mfa" | null;
}

export const initialSignInState: SignInState = {
  error: null,
  email: "",
  next: null,
};

export interface ForgotPasswordState {
  email: string;
  error: string | null;
  success: boolean;
}

export const initialForgotPasswordState: ForgotPasswordState = {
  email: "",
  error: null,
  success: false,
};

export interface ResetPasswordState {
  /**
   * The password was saved: who signs in now, and where to go after it. An API from
   * before the update does not say whether the new password signs in (null).
   */
  done?: {
    email: string;
    passwordReady: boolean | null;
    returnTo: string | null;
  };
  error: string | null;
}

export const initialResetPasswordState: ResetPasswordState = { error: null };

export interface EmailCodeState {
  email: string;
  error: string | null;
  // Set when the API asked for the "not a robot" check (Turnstile, #3086): the
  // form then shows the widget, and keeps it for the next request.
  needsCheck?: boolean;
  // Set when a code was just sent: seconds before a new one may be asked for.
  resendAfterSeconds?: number;
  // "email": ask for an address; "code": the 6-digit code was sent;
  // "mfa": the account also needs its authenticator code.
  step: "email" | "code" | "mfa";
}

export const initialEmailCodeState: EmailCodeState = {
  email: "",
  error: null,
  step: "email",
};
