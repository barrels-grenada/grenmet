import type { Route } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { grenadaTime } from "@/lib/desk/board-time";
import { NOT_DONE_COOKIE, readNotDoneNotes } from "@/lib/desk/not-done";

/**
 * Says on the first page after an update of the desk that the last action on the page
 * before it was refused: that page may have loaded itself again with the answer. Each
 * notice leads to its own warning, because several can be open in several tabs. The
 * next step on that warning takes it away.
 */
export async function NotDoneNotice() {
  const value = (await cookies()).get(NOT_DONE_COOKIE)?.value;
  const notes = value ? readNotDoneNotes(value, new Date()) : [];
  if (notes.length === 0) return null;
  return notes.map((note) => (
    <div
      className="border-destructive mb-6 space-y-1 rounded-lg border-2 p-4"
      key={note.alertId ?? "desk"}
      role="alert"
    >
      <p className="font-semibold">
        {note.title} at {grenadaTime(note.at)}. Nothing was sent then.
      </p>
      <p className="text-body-sm">
        The desk was updated while the page was open, so the page loaded again
        and what was typed is gone. Look where the warning stands now. If it
        still has to go out, start again from its page.
      </p>
      {note.alertId ? (
        <Link
          className="text-body-sm inline-flex min-h-11 items-center font-medium underline"
          href={`/desk/alerts/${note.alertId}` as Route}
        >
          Open the warning this is about
        </Link>
      ) : null}
    </div>
  ));
}
