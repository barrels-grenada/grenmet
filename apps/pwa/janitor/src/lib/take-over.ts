// A sign-in that lands while another person's session is still on the phone. Their
// waiting work goes out first, as them; what is left is asked about, and nothing
// is deleted before the answer. Until then the new session is in memory only, so a
// window closed meanwhile leaves the phone as it was.

import type { SessionLoginResponse } from "@barrelsgd/api-client";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { reportError } from "@/lib/report-error";
import type { JanitorSession, Person } from "@/lib/session";
import type { WorkJobOf, WorkPayload } from "@/lib/work-queue";
import { jobKeys, workSender, workStore } from "@/lib/work-queue";

/** How long a new person waits for the last one's work to go out. */
export const SEND_WAIT_MS = 10_000;

/**
 * The work that taking over would delete, still to send or refused and not yet
 * dismissed: `before`'s, or everyone else's while unknown.
 */
export function workBefore(
  before: Person | null,
  login: SessionLoginResponse,
  status: WorkJobOf["status"]
): string[] {
  return jobKeys(
    (ownerId) => (before ? ownerId === before.id : ownerId !== login.user.id),
    status
  );
}

const hasWorkBefore = (before: Person | null, login: SessionLoginResponse) =>
  workBefore(before, login, "pending").length > 0 ||
  workBefore(before, login, "rejected").length > 0;

/** Sends the stored person's waiting work as them, for at most `waitMs`. */
async function sendWaiting(
  session: JanitorSession,
  waitMs: number
): Promise<void> {
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = async () => {
    await session.ensureFresh();
    const person = session.person();
    if (person && !over) {
      await createWorkOutbox<WorkPayload>({
        isOnline: () => !over && navigator.onLine,
        ownerId: person.id,
        send: workSender(session),
        store: workStore(person.id),
      }).flush();
    }
  };
  const wait = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  try {
    await Promise.race([send(), wait]);
  } catch (error) {
    reportError(error, "janitor-take-over");
  } finally {
    over = true;
    clearTimeout(timer);
  }
}

/** Taken over, or a question first: `before` is null when the phone could not ask who it is. */
export type Settled =
  | { readonly kind: "ask"; readonly before: Person | null }
  | { readonly kind: "taken-over" };

/** Takes over at once when nothing of another person waits, or once it was all sent. */
export async function settleSignIn(
  session: JanitorSession,
  login: SessionLoginResponse,
  waitMs = SEND_WAIT_MS
): Promise<Settled> {
  if (session.hasSession() && hasWorkBefore(null, login)) {
    await sendWaiting(session, waitMs);
    const before = session.person();
    // A session that has ended cannot send, and its work ended with it.
    if (session.hasSession() && hasWorkBefore(before, login)) {
      return { kind: "ask", before };
    }
  }
  await session.takeOver(login);
  return { kind: "taken-over" };
}
