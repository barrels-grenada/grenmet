import { cookies } from "next/headers";
import { grenadaTime } from "@/lib/desk/board-time";
import { NOT_DONE_COOKIE, readNotDoneNote } from "@/lib/desk/not-done";

/**
 * Says on the first page after an update of the desk that the last action on the page
 * before it was refused: that page may have loaded itself again with the answer. The
 * next step on a warning takes the note away, and so does another action that was done
 * when the note is not about a warning.
 */
export async function NotDoneNotice() {
  const value = (await cookies()).get(NOT_DONE_COOKIE)?.value;
  const note = value ? readNotDoneNote(value, new Date()) : null;
  if (!note) return null;
  return (
    <div
      className="border-destructive mb-6 space-y-1 rounded-lg border-2 p-4"
      role="alert"
    >
      <p className="font-semibold">
        {note.title} at {grenadaTime(note.at)}. Nothing was sent then.
      </p>
      <p className="text-body-sm">
        The desk was updated while the page was open, so the page loaded again
        and what was typed is gone. Look where the warning stands now. If it
        still has to go out, start again from this page.
      </p>
    </div>
  );
}
