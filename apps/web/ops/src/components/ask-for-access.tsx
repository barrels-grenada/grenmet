import { askToJoinUrl } from "@barrelsgd/ui/lib/ask-to-join";
import { env } from "@/lib/env";

/** The way on for a person whose role does not include a screen. */
export function AskForAccess() {
  return (
    <a
      className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
      href={askToJoinUrl(env.AUTH_APP_URL, "ops")}
    >
      Ask for access
    </a>
  );
}
