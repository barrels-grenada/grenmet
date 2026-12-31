/** The word that confirms "delete it now": the same one as on the delete page. */
export const DELETE_CONFIRMATION = "DELETE";

/** Form field names, shared by the form and the server action. */
export const INTENT_FIELD = "intent";
export const NOT_ME_FIELD = "closed_by_someone_else";
export const CONFIRM_FIELD = "confirmation";

export type RestoreIntent = "send" | "check" | "restore" | "wipe";

export interface RestoreState {
  /** The emailed code, kept while the authenticator is asked for. */
  code?: string;
  email: string;
  error: string | null;
  /** Counts the refused codes: each one empties the field for the next try. */
  refused?: number;
  /** Set when a code was just sent: seconds before a new one may be asked for. */
  resendAfterSeconds?: number;
  /** When the details are wiped, as the API sent it. */
  restorableUntil?: string;
  /**
   * "email": which account; "code": the 6-digit code was sent; "second": the
   * authenticator too; "choose": proven, restore it or delete it now; then the end.
   */
  step: "email" | "code" | "second" | "choose" | "restored" | "wiped";
}

export const RESTORE_START: RestoreState = {
  email: "",
  error: null,
  step: "email",
};
