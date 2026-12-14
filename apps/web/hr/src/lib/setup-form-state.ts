export interface SetupFormState {
  message: string;
  status: "idle" | "done" | "error";
}

export const SETUP_FORM_IDLE: SetupFormState = {
  message: "",
  status: "idle",
};
