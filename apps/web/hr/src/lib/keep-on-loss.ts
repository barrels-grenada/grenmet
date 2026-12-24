import {
  unstable_isUnrecognizedActionError as isOlderPage,
  unstable_rethrow as rethrow,
} from "next/navigation";
import type { SentFields } from "@/lib/sent-fields";
import { sentFields } from "@/lib/sent-fields";

/**
 * Nobody can tell whether it was stored. Sending again is safe: the API keeps the
 * form's id for 24 hours, and refuses leave on dates that a request already holds.
 */
export const NO_ANSWER =
  "We did not get an answer, so this may have been sent. Check your connection and send it again today: it is stored only once.";
/** A lost session looks the same to the page as a lost connection. */
export const STILL_SIGNED_IN =
  "If that fails too, open HR in a new tab, sign in if it asks, and send again here.";
export const OLDER_PAGE =
  "HR was updated while this page was open, so nothing was sent. Copy what you typed, then reload the page.";

interface FormState {
  message: string;
  sent?: SentFields;
  status: "idle" | "done" | "error";
}

/**
 * A lost connection makes an action throw, and the error page would take the
 * form with everything typed in it, and its id. Keep both on the page instead.
 */
export function keepOnLoss<State extends FormState>(
  action: (previous: State, data: FormData) => Promise<State>,
  more?: (data: FormData) => Partial<State>
) {
  return async (previous: State, data: FormData): Promise<State> => {
    try {
      return await action(previous, data);
    } catch (error) {
      // A redirect, such as to the sign-in page, is not a lost answer.
      rethrow(error);
      const names = [...data.keys()].filter((name) => !name.startsWith("sign"));
      return {
        ...previous,
        ...more?.(data),
        message: isOlderPage(error)
          ? OLDER_PAGE
          : `${NO_ANSWER} ${STILL_SIGNED_IN}`,
        sent: sentFields(data, names),
        status: "error",
      };
    }
  };
}
