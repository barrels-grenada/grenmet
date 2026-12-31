/** A saved draft: which one, and the change that is now the newest. */
export interface SavedDraft {
  id: string;
  updated_at: string;
}

export interface SetupFormState {
  /** The API wants a fresh authenticator code first: the form asks for it. */
  code?: boolean;
  /** The draft that was saved, for a form that stays open on it. */
  draft?: SavedDraft;
  message: string;
  status: "idle" | "done" | "error";
}

export const SETUP_FORM_IDLE: SetupFormState = {
  message: "",
  status: "idle",
};

/**
 * Sent by a form that stays open after a save, so that the action answers where it would
 * otherwise go to another page. With scripts off it is missing.
 */
export const STAYS_FIELD = "stays";
