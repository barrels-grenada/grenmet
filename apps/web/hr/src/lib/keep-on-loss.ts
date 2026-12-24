import { unstable_rethrow as rethrow } from "next/navigation";
import type { SentFields } from "@/lib/sent-fields";
import { sentFields } from "@/lib/sent-fields";

export const NO_ANSWER =
  "We did not get an answer, so this may have been sent. Check your connection and send it again: it is stored only once.";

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
        message: NO_ANSWER,
        sent: sentFields(data, names),
        status: "error",
      };
    }
  };
}
