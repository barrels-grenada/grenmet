// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWarnings } from "@/lib/me-source";
import { BusSession, OWNER_KEY, parseLogin } from "@/lib/session";
import type { BusJob, WorkPayload } from "@/lib/work-payload";
import { workSender } from "@/lib/work-queue";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/bus-fetch";

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const MINE = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const THEIRS = "11111111-2222-4333-8444-555555555555";
const AT = "2026-12-23T08:00:00Z";

const CHECK_INS = "POST /api/v1/transport/me/check-ins";
const CHECK_IN: WorkPayload = {
  day: "2026-12-23",
  label: "Palm Row",
  madeAt: AT,
  stopId: 4,
  tripId: 7,
  type: "check-in",
};

/** What each kind of waiting work calls. */
const WORK: readonly (readonly [string, WorkPayload])[] = [
  [CHECK_INS, CHECK_IN],
  [
    "POST /api/v1/transport/me/check-in-undos",
    {
      day: "2026-12-23",
      label: "Palm Row",
      madeAt: AT,
      tripId: 7,
      type: "check-in-undo",
    },
  ],
  [
    "POST /api/v1/transport/me/run-steps",
    {
      label: "Palm Row",
      mark: { madeAt: AT, runId: 3, step: "stop", stopId: 1, stopSequence: 1 },
      type: "mark",
    },
  ],
];

function loginOf(id: string, accessExpiresInMs?: number) {
  const body = loginBody({ accessExpiresInMs });
  return {
    ...body,
    session: { ...body.session, user_id: id },
    user: { ...body.user, id },
  };
}

function jobOf(payload: WorkPayload): BusJob {
  return {
    key: "key-1",
    kind: payload.type,
    ownerId: MINE,
    payload,
    status: "pending",
    storedAt: AT,
  };
}

const listener = { onCheckIn: vi.fn(), onMark: vi.fn() };

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("waiting work on a shared phone", () => {
  it.each(WORK)(
    "is not sent as the person a second window signed in: %s",
    async (route, payload) => {
      const session = new BusSession({
        origin: ORIGIN,
        storage: window.localStorage,
      });
      // The access token is about to end; its renewal answers as somebody else.
      session.adopt(parseLogin(loginOf(MINE, 1000)));
      const spy = routeFetch({
        [REFRESH]: () => json(200, loginOf(THEIRS)),
        [route]: () => json(200, {}),
      });

      const result = await workSender(session, listener)(jobOf(payload));

      expect(result).toEqual({ outcome: "retry" });
      expect(countCalls(spy, REFRESH)).toBe(1);
      expect(countCalls(spy, route)).toBe(0);
      expect(session.hasSession()).toBe(true);
    }
  );

  it.each(WORK)(
    "is not sent again as somebody else after a 401: %s",
    async (route, payload) => {
      const session = new BusSession({
        origin: ORIGIN,
        storage: window.localStorage,
      });
      session.adopt(parseLogin(loginOf(MINE)));
      const spy = routeFetch({
        [REFRESH]: () => json(200, loginOf(THEIRS)),
        [route]: () => json(401, {}),
      });

      const result = await workSender(session, listener)(jobOf(payload));

      expect(result).toEqual({ outcome: "retry" });
      expect(countCalls(spy, route)).toBe(1);
      expect(session.hasSession()).toBe(true);
    }
  );

  it.each(WORK)(
    "waits when the server says there were too many: %s",
    async (route, payload) => {
      const session = new BusSession({
        origin: ORIGIN,
        storage: window.localStorage,
      });
      session.adopt(parseLogin(loginOf(MINE)));
      routeFetch({
        [route]: () => json(429, { error: "Rate limit exceeded" }),
      });

      const result = await workSender(session, listener)(jobOf(payload));

      expect(result).toEqual({ outcome: "retry" });
    }
  );

  it("goes out after a reload, once the renewed session names its owner", async () => {
    window.localStorage.setItem("bus.session", "kept");
    window.localStorage.setItem(OWNER_KEY, MINE);
    const session = new BusSession({
      origin: ORIGIN,
      storage: window.localStorage,
    });
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginOf(MINE)),
      [CHECK_INS]: async (request) =>
        json(200, {
          ...(await request.json()),
          checkedInAt: AT,
          runId: 11,
          undoUntil: AT,
        }),
    });

    const result = await workSender(session, listener)(jobOf(CHECK_IN));

    expect(result).toEqual({ outcome: "sent" });
    expect(countCalls(spy, CHECK_INS)).toBe(1);
  });
});

describe("what Me loads", () => {
  it("never signs the person out, however often it is refused", async () => {
    const session = new BusSession({
      origin: ORIGIN,
      storage: window.localStorage,
    });
    session.adopt(parseLogin(loginOf(MINE)));
    routeFetch({
      "GET /api/cap/warnings": () => json(401, {}),
      [REFRESH]: () => json(200, loginOf(MINE)),
    });

    const outcome = await loadWarnings(session);

    expect(outcome.ok).toBe(false);
    expect(session.hasSession()).toBe(true);
  });
});
