import { describe, expect, it, vi } from "vitest";
import { sideCall } from "./side-call";

const unauthorised = () => Object.assign(new Error("refused"), { status: 401 });

function fakeSession() {
  const state = { person: { id: "one" } as { id: string } | null, token: "a" };
  return {
    authorisation: () => ({ Authorization: `Bearer ${state.token}` }),
    ensureFresh: vi.fn(() => Promise.resolve()),
    person: () => state.person,
    refresh: vi.fn((_stale: string | null) => {
      state.token = "b";
      return Promise.resolve();
    }),
    state,
  };
}

describe("sideCall", () => {
  it("answers without a renewal when the call works", async () => {
    const session = fakeSession();
    await expect(sideCall(session, async () => "ok")).resolves.toBe("ok");
    expect(session.ensureFresh).toHaveBeenCalledTimes(1);
    expect(session.refresh).not.toHaveBeenCalled();
  });

  it("renews once with the token it used and tries again after a 401", async () => {
    const session = fakeSession();
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(unauthorised())
      .mockResolvedValue("ok");
    await expect(sideCall(session, run)).resolves.toBe("ok");
    expect(session.refresh).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("hands back a 401 that stays after a good renewal", async () => {
    const session = fakeSession();
    const run = vi.fn(() => Promise.reject(unauthorised()));
    await expect(sideCall(session, run)).rejects.toMatchObject({ status: 401 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(session.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not hide a session that ended: the refused renewal is the error", async () => {
    const session = fakeSession();
    session.refresh.mockRejectedValue(new Error("session ended"));
    const run = vi.fn(() => Promise.reject(unauthorised()));
    await expect(sideCall(session, run)).rejects.toThrow("session ended");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([null, { id: "two" }])(
    "does not try again for %j after the caller left",
    async (next) => {
      const session = fakeSession();
      session.refresh.mockImplementation(() => {
        session.state.person = next;
        return Promise.resolve();
      });
      const run = vi.fn(() => Promise.reject(unauthorised()));
      await expect(sideCall(session, run)).rejects.toMatchObject({
        status: 401,
      });
      expect(run).toHaveBeenCalledTimes(1);
    }
  );

  it("leaves every other error alone", async () => {
    const session = fakeSession();
    const run = vi.fn(() => Promise.reject(new TypeError("no signal")));
    await expect(sideCall(session, run)).rejects.toThrow("no signal");
    expect(session.refresh).not.toHaveBeenCalled();
  });
});
