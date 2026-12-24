// A sign-in that lands while work of other people is still on the phone. The person
// whose session is stored gets theirs sent first, as them; what is left of anybody's
// is asked about, whether or not that session still lives. Nothing is deleted before
// the answer, and then only what was counted. Until then the new session is in memory
// only, so a window closed meanwhile leaves the phone as it was.

import type { SessionLoginResponse } from "@barrelsgd/api-client";
import type { OwnedSession } from "@barrelsgd/pwa-kit/lib/owner-call";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { sessionEnded } from "@/lib/problems";
import { reportError } from "@/lib/report-error";
import type { BusSession, Person } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-payload";
import type { CountedJob, SentListener } from "@/lib/work-queue";
import { jobsOf, queueOf, workSender } from "@/lib/work-queue";

/** How long a new person waits for the last one's work to go out. */
export const SEND_WAIT_MS = 10_000;

/** The first person's screens are closed: nobody shows what the server answers. */
const NOBODY_LISTENS: SentListener = {
  onCheckIn: () => undefined,
  onMark: () => undefined,
};

/** Everybody's work but that of the person who signs in: what going on would delete. */
export function workOfOthers(login: SessionLoginResponse): CountedJob[] {
  return jobsOf((ownerId) => ownerId !== login.user.id);
}

/**
 * Sends the stored person's waiting work as them, for at most `waitMs`, and says who
 * they are. After that nothing more of it starts, not even the next mark.
 */
async function sendWaiting(
  session: BusSession,
  waitMs: number
): Promise<Person | null> {
  let over = false;
  let before: Person | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const whileWaiting: OwnedSession = {
    call: (run) =>
      session.call(() => (over ? Promise.reject(sessionEnded()) : run())),
    person: () => (over ? null : session.person()),
  };
  const send = async () => {
    await session.ensureFresh();
    before = session.person();
    if (before && !over) {
      await createWorkOutbox<WorkPayload>({
        isOnline: () => !over && navigator.onLine,
        ...queueOf(before.id),
        send: workSender(whileWaiting, NOBODY_LISTENS),
      }).flush();
    }
  };
  const wait = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  try {
    await Promise.race([send(), wait]);
  } catch (error) {
    reportError(error, "bus-take-over");
  } finally {
    over = true;
    clearTimeout(timer);
  }
  return before;
}

/** Taken over, or a question first: `before` is null when nobody can be named. */
export type Settled =
  | { readonly kind: "ask"; readonly before: Person | null }
  | { readonly kind: "taken-over" };

/** Takes over at once when nothing of anybody else waits, or once it was all sent. */
export async function settleSignIn(
  session: BusSession,
  login: SessionLoginResponse,
  waitMs = SEND_WAIT_MS
): Promise<Settled> {
  if (workOfOthers(login).length > 0) {
    const before = session.hasSession()
      ? await sendWaiting(session, waitMs)
      : null;
    if (workOfOthers(login).length > 0) {
      // Also for a window closed at the question; `takeOver` takes it back.
      session.askFresh(true);
      return {
        kind: "ask",
        before: before?.id === login.user.id ? null : before,
      };
    }
  }
  await session.takeOver(login);
  return { kind: "taken-over" };
}
