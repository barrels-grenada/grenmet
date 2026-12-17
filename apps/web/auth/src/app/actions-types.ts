export interface SignInState {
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
  error: string | null;
  // "mfa": the account has two-step verification, so the authenticator code is asked
  // for before anything changes.
  next: "mfa" | null;
  // Set only when the password was saved but no session was opened.
  success: boolean;
}

export const initialResetPasswordState: ResetPasswordState = {
  error: null,
  next: null,
  success: false,
};

export interface EmailCodeState {
  email: string;
  error: string | null;
  // Set when the API asked for the "not a robot" check (Turnstile, #3086): the
  // form then shows the widget, and keeps it for the next request.
  needsCheck?: boolean;
  // The newsletter box was ticked: a resend asks for it again.
  newsletter?: boolean;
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
