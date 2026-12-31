/**
 * State of the change-email form and of "add a password"'s code step. `codeSent` is
 * set after a code was emailed. `confirm` carries the sentence for the inline
 * "Confirm it's you" when the API wants a fresh confirmation first (#3083).
 */
export interface EmailChangeState {
  codeSent: boolean;
  confirm?: string | null;
  error: string | null;
}

export const initialEmailChangeState: EmailChangeState = {
  error: null,
  codeSent: false,
  confirm: null,
};

/**
 * What a guarded security action came to (#3083). `confirm` means the API wants a
 * fresh "Confirm it's you" first: the page shows it inline and runs the action again.
 * Errors travel as values because a thrown server-action error loses its message.
 */
export type GuardedResult<T> =
  | { readonly status: "ok"; readonly value: T }
  | { readonly status: "confirm"; readonly message: string }
  | {
      readonly status: "error";
      readonly message: string;
      /** The API was never asked, so nothing can have changed. */
      readonly unchanged?: true;
    };
