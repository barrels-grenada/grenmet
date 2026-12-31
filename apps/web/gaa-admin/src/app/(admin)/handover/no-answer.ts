/**
 * No answer came, so it may have been saved: the connection dropped, or the person
 * was signed out and the request was sent on to the sign-in page. A
 * second try is safe: the API refuses a handover that does not follow the
 * newest one, and a second signature.
 */
export const NO_ANSWER = {
  error:
    "No answer came, so we cannot tell whether it was saved. The connection dropped, or you were signed out. Your text is still here. Look in another tab whether you are signed in, then try again: nothing is saved twice.",
};
