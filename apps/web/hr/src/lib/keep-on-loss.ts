import {
  unstable_isUnrecognizedActionError as isOlderPage,
  unstable_rethrow as rethrow,
} from "next/navigation";
import { NO_ANSWER, OLDER_PAGE, STILL_SIGNED_IN } from "@/lib/loss-words";
import type { SentFields } from "@/lib/sent-fields";
import { sentFields } from "@/lib/sent-fields";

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
