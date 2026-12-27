/** The form field that makes the server ask who is signing in when a session exists. */
export const ASK_WHEN_SIGNED_IN = "ask_when_signed_in";

export function AskWhenSignedInField({ ask }: { readonly ask: boolean }) {
  return (
    <input name={ASK_WHEN_SIGNED_IN} type="hidden" value={ask ? "1" : ""} />
  );
}
