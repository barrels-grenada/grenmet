export interface SetupFormState {
  /** The API wants a fresh authenticator code first: the form asks for it. */
  code?: boolean;
  message: string;
  status: "idle" | "done" | "error";
}

export const SETUP_FORM_IDLE: SetupFormState = {
  message: "",
  status: "idle",
};
