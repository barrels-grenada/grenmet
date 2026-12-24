/*
 * Calls that belong to one person. A second window on a shared phone can leave
 * this one with the next person's session token: the access token stays the first
 * person's until it is renewed, and then the same session answers as somebody
 * else. Work made by the first person must then stop, not go out as the second.
 */

/** What an owned call needs of an app's session class. */
export interface OwnedSession {
  /** Renews the access token when needed, runs, and runs once more after a 401. */
  call: <T>(run: () => Promise<T>) => Promise<T>;
  person: () => { readonly id: string } | null;
}

/** All an API helper needs of a session; give it this, not the session itself. */
export type SessionCaller = Pick<OwnedSession, "call">;

export class OwnerChangedError extends Error {
  constructor() {
    super("The person who made this is no longer signed in.");
    this.name = "OwnerChangedError";
  }
}

/**
 * The session for `ownerId`'s calls only. The owner is checked inside each call,
 * so after the renewal it may have waited for and again before the second try. A
 * call for anybody else is not sent and fails with `refusal()`. That error must not
 * read as a 401 to the app's session: the session would renew, ask again and then
 * end, which signs out the person who is signed in now.
 */
export function callerFor(
  session: OwnedSession,
  ownerId: string,
  refusal: () => Error = () => new OwnerChangedError()
): SessionCaller {
  return {
    call: (run) =>
      session.call(() =>
        session.person()?.id === ownerId ? run() : Promise.reject(refusal())
      ),
  };
}

/**
 * A work outbox's `send` that only ever sends a job as the person who made it.
 * `send` gets the job and a caller for its owner; it must make every call through
 * that caller. A job of somebody else waits.
 */
export function ownedSender<J extends { readonly ownerId: string }, R>(
  session: OwnedSession,
  send: (job: J, caller: SessionCaller) => Promise<R>,
  refusal?: () => Error
): (job: J) => Promise<R | { readonly outcome: "retry" }> {
  return async (job) => {
    const person = session.person();
    // Nobody yet (the session has not been renewed since a reload) is settled by
    // the check inside the call.
    if (person !== null && person.id !== job.ownerId) {
      return { outcome: "retry" };
    }
    return await send(job, callerFor(session, job.ownerId, refusal));
  };
}
