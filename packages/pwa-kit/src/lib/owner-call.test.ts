import { describe, expect, it, vi } from "vitest";
import { callerFor, OwnerChangedError, ownedSender } from "./owner-call";

interface Person {
  readonly id: string;
}

/** A session that renews before a call, and once more after a first failure. */
function fakeSession(first: Person | null = { id: "one" }) {
  const state = { person: first };
  const renew = vi.fn(() => Promise.resolve());
  return {
    call: async <T>(run: () => Promise<T>): Promise<T> => {
      await renew();
      try {
        return await run();
      } catch (error) {
        if (error instanceof OwnerChangedError) {
          throw error;
        }
        await renew();
        return await run();
      }
    },
    person: () => state.person,
    renew,
    state,
  };
}

/** The renewal answers for somebody else from its `nth` time on. */
function swapAt(session: ReturnType<typeof fakeSession>, nth: number) {
  session.renew.mockImplementation(() => {
    if (session.renew.mock.calls.length >= nth) {
      session.state.person = { id: "two" };
    }
    return Promise.resolve();
  });
}

describe("callerFor", () => {
  it("runs the owner's call", async () => {
    const caller = callerFor(fakeSession(), "one");
    await expect(caller.call(async () => "ok")).resolves.toBe("ok");
  });

  it("sends nothing when the renewal before the call brings somebody else", async () => {
    const session = fakeSession();
    swapAt(session, 1);
    const run = vi.fn(async () => "ok");
    await expect(callerFor(session, "one").call(run)).rejects.toThrow(
      OwnerChangedError
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("does not try again as somebody else after a refused token", async () => {
    const session = fakeSession();
    swapAt(session, 2);
    const run = vi.fn(() => Promise.reject(new Error("401")));
    await expect(callerFor(session, "one").call(run)).rejects.toThrow(
      OwnerChangedError
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("fails with the app's own error when it gives one", async () => {
    const caller = callerFor(
      fakeSession({ id: "two" }),
      "one",
      () => new Error("session ended")
    );
    await expect(caller.call(async () => "ok")).rejects.toThrow(
      "session ended"
    );
  });
});

describe("ownedSender", () => {
  const job = { key: "k", ownerId: "one" };

  it("gives the job to send with a caller of its owner", async () => {
    const session = fakeSession();
    const send = ownedSender(session, async (sent: typeof job, caller) => ({
      outcome: "sent" as const,
      said: await caller.call(async () => sent.key),
    }));
    await expect(send(job)).resolves.toEqual({ outcome: "sent", said: "k" });
  });

  it("holds a job back while somebody else is signed in", async () => {
    const send = vi.fn();
    await expect(
      ownedSender(fakeSession({ id: "two" }), send)(job)
    ).resolves.toEqual({ outcome: "retry" });
    expect(send).not.toHaveBeenCalled();
  });

  it("stops between two calls of one job when the person changes", async () => {
    const session = fakeSession();
    swapAt(session, 2);
    const second = vi.fn(async () => "ok");
    const send = ownedSender(session, async (_job: typeof job, caller) => {
      await caller.call(async () => "ok");
      return await caller.call(second);
    });
    await expect(send(job)).rejects.toThrow(OwnerChangedError);
    expect(second).not.toHaveBeenCalled();
  });

  it("lets the call decide before anybody is known", async () => {
    const session = fakeSession(null);
    session.renew.mockImplementation(() => {
      session.state.person = { id: "one" };
      return Promise.resolve();
    });
    const send = ownedSender(session, (_job: typeof job, caller) =>
      caller.call(async () => ({ outcome: "sent" as const }))
    );
    await expect(send(job)).resolves.toEqual({ outcome: "sent" });
  });
});
