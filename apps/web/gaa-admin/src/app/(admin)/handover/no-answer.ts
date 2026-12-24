/**
 * The connection dropped before an answer came, so it may have been saved. A
 * second try is safe: the API refuses a handover that does not follow the
 * newest one, and a second signature.
 */
export const NO_ANSWER = {
  error:
    "The connection dropped, so we cannot tell whether it was saved. Your text is still here. Try again: nothing is saved twice.",
};
