// @vitest-environment jsdom

import type { PunchOutbox } from "@barrelsgd/pwa-kit/lib/punch-outbox";
import { createPunchOutbox } from "@barrelsgd/pwa-kit/lib/punch-outbox";
import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeTab } from "@/components/me-tab";
import { punchSender, shiftTimes } from "@/lib/me-source";
import { JanitorSession, parseLogin } from "@/lib/session";
import { usePunchOutbox } from "@/lib/use-punch-outbox";
import type { WorkPayload } from "@/lib/work-queue";
import { workSender, workStore } from "@/lib/work-queue";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

const RE_TERMINAL = /Terminal/u;
const SHIFTS = "GET /api/v1/janitorial/me/shift-assignments";
const NOTICES = "GET /api/v1/notifications";
const WARNINGS = "GET /api/cap/warnings";
const CLOCK = "POST /api/v1/hr/attendance/clock";
const REFRESH = "POST /api/v1/auth/sessions/refresh";
const USER_ID = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";

const SHIFT = {
  id: "99999999-2222-4333-8444-555555555555",
  workDate: "2026-12-11",
  shiftName: "Morning",
  startsAt: "06:00",
  endsAt: "14:00",
  zoneId: 1,
  zoneName: "Terminal",
  note: null,
  areas: [],
};
const WARNING_FEED = {
  as_of: "2026-12-10T10:00:00Z",
  activeCount: 1,
  groups: [
    {
      name: "Wind",
      alerts: [
        {
          identifier: "w-1",
          event: "High wind",
          headline: "Gusts to 60 km/h",
          areas: ["Grenada"],
          expires: null,
          severity: "Moderate",
          status: "Actual",
        },
      ],
    },
  ],
};

const PERSON = {
  id: USER_ID,
  email: "cleaner@example.test",
  fullName: "Test Cleaner",
};

function session(): JanitorSession {
  const next = new JanitorSession({ origin: ORIGIN, storage: null });
  next.adopt(parseLogin(loginBody({})));
  return next;
}

function outboxFor(active: JanitorSession): PunchOutbox {
  return createPunchOutbox({
    ownerId: USER_ID,
    send: punchSender(active),
    store: { load: () => [], save: () => undefined },
  });
}

const RE_SYSTEM_PING = /Internal ping/u;
const RE_DRAFT_TEXT = /Unsent text/u;
const WARNING =
  "2 waiting to send for Test Cleaner. 1 not accepted for Test Cleaner. Signing out deletes it. Wait for signal first.";
const RE_WAITING = /waiting to send/u;

/** A Storage that holds nothing yet. */
function memoryStorage(): Storage {
  return {
    clear: () => undefined,
    getItem: () => null,
    key: () => null,
    length: 0,
    removeItem: () => undefined,
    setItem: () => undefined,
  };
}

function renderMe(
  active: JanitorSession,
  onSignOut = vi.fn(),
  queue: WorkOutbox<WorkPayload> | null = null
) {
  render(
    <MeTab
      busy={false}
      onSignOut={onSignOut}
      outbox={outboxFor(active)}
      person={PERSON}
      queue={queue}
      session={active}
    />
  );
  return onSignOut;
}

const allRoutes = {
  [SHIFTS]: () => json(200, [SHIFT]),
  [WARNINGS]: () => json(200, WARNING_FEED),
};

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Me tab in Janitor", () => {
  it("shows roster and warnings from the API, and never asks for notices", async () => {
    const spy = routeFetch(allRoutes);
    renderMe(session());
    expect(await screen.findByText(RE_TERMINAL)).toBeInTheDocument();
    expect(await screen.findByText("High wind")).toBeInTheDocument();
    expect(screen.getByText("Gusts to 60 km/h (Grenada)")).toBeInTheDocument();
    expect(screen.queryByText("Notices")).toBeNull();
    expect(countCalls(spy, NOTICES)).toBe(0);
  });

  it("labels drills and hides messages that are not for the public", async () => {
    const alert = (identifier: string, event: string, status: string) => ({
      identifier,
      event,
      headline: " headline",
      areas: ["Grenada"],
      expires: null,
      severity: "Moderate",
      status,
    });
    routeFetch({
      ...allRoutes,
      [WARNINGS]: () =>
        json(200, {
          ...WARNING_FEED,
          groups: [
            {
              name: "Wind",
              alerts: [
                alert("w-1", "High wind", "Actual"),
                alert("w-2", "Siren check", "Test"),
                alert("w-3", "Evacuation drill", "Exercise"),
                alert("w-4", "Internal ping", "System"),
                alert("w-5", "Unsent text", "Draft"),
              ],
            },
          ],
        }),
    });
    renderMe(session());
    expect(await screen.findByText("High wind")).toBeInTheDocument();
    expect(screen.getByText("Test: Siren check")).toBeInTheDocument();
    expect(screen.getByText("Exercise: Evacuation drill")).toBeInTheDocument();
    expect(screen.queryByText(RE_SYSTEM_PING)).toBeNull();
    expect(screen.queryByText(RE_DRAFT_TEXT)).toBeNull();
  });

  it("warns before sign-out what it deletes, and hands over just that", () => {
    routeFetch(allRoutes);
    const jobs = ["a", "b", "c"].map((key) => ({
      key,
      kind: "scan",
      ownerId: USER_ID,
      payload: { qrToken: "x", type: "scan" },
      status: key === "c" ? "rejected" : "pending",
      storedAt: new Date().toISOString(),
    }));
    window.localStorage.setItem(
      `janitor.work.${USER_ID}`,
      JSON.stringify(jobs)
    );
    const onSignOut = renderMe(session());
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(
      onSignOut.mock.calls[0]?.[0].map((job: { key: string }) => job.key)
    ).toEqual(["a", "b", "c"]);
  });

  it("counts work the phone could not store, and each piece once", async () => {
    routeFetch(allRoutes);
    const active = session();
    const full = {
      ...memoryStorage(),
      setItem: () => {
        throw new Error("full");
      },
    };
    const queue = createWorkOutbox<WorkPayload>({
      isOnline: () => false,
      ownerId: USER_ID,
      send: workSender(active),
      store: workStore(USER_ID, full),
    });
    const scan = { qrToken: "x", type: "scan" } as const;
    await queue.enqueue("scan", scan, "a");
    await queue.enqueue("scan", scan, "b");
    window.localStorage.setItem(
      `janitor.work.${USER_ID}`,
      JSON.stringify(queue.list().slice(0, 1))
    );
    const onSignOut = renderMe(active, vi.fn(), queue);
    expect(screen.getByText(RE_WAITING)).toHaveTextContent(
      "2 waiting to send for Test Cleaner. Signing out deletes it."
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(
      onSignOut.mock.calls[0]?.[0].map((job: { key: string }) => job.key)
    ).toEqual(["a", "b"]);
  });

  it("says nothing about waiting work when there is none", () => {
    routeFetch(allRoutes);
    renderMe(session());
    expect(screen.queryByText(RE_WAITING)).toBeNull();
  });

  it("gives a contractor no payslip section and calls no HR route", async () => {
    const spy = routeFetch(allRoutes);
    renderMe(session());
    await screen.findByText("High wind");
    expect(screen.queryByText("Payslips")).toBeNull();
    const paths = spy.mock.calls.map(([r]) => new URL(r.url).pathname);
    expect(paths.some((p) => p.includes("/hr/"))).toBe(false);
  });

  it("says each section is empty, without sample data", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, []),
      [WARNINGS]: () =>
        json(200, { ...WARNING_FEED, activeCount: 0, groups: [] }),
    });
    renderMe(session());
    await waitFor(() =>
      expect(screen.getAllByText("Nothing to show")).toHaveLength(2)
    );
  });

  it("keeps the cleaner signed in when a section's route refuses the app's token", async () => {
    // What the API answers to an app token on a staff route, however fresh it is.
    const refused = () =>
      json(401, { detail: "This sign-in is limited to another app" });
    const spy = routeFetch({
      [SHIFTS]: refused,
      [WARNINGS]: refused,
      [REFRESH]: () => json(200, loginBody({ accessToken: "access-two" })),
    });
    const active = session();
    const ended = vi.fn();
    active.onEnded(ended);
    renderMe(active);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(
        2
      )
    );
    expect(countCalls(spy, REFRESH)).toBeGreaterThanOrEqual(1);
    expect(ended).not.toHaveBeenCalled();
    expect(active.hasSession()).toBe(true);
  });

  it("returns to sign-in when the session itself has expired", async () => {
    const refused = () => json(401, { detail: "no" });
    routeFetch({
      [SHIFTS]: refused,
      [WARNINGS]: refused,
      [REFRESH]: refused,
    });
    const active = session();
    const ended = vi.fn();
    active.onEnded(ended);
    renderMe(active);
    await waitFor(() => expect(ended).toHaveBeenCalledWith("expired"));
    expect(active.hasSession()).toBe(false);
  });

  it("shows an error for a failed section and loads it again on retry", async () => {
    let fail = true;
    const spy = routeFetch({
      ...allRoutes,
      [WARNINGS]: () =>
        fail ? json(500, { detail: "x" }) : json(200, WARNING_FEED),
    });
    renderMe(session());
    const retry = await screen.findByRole("button", { name: "Try again" });
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByText("High wind")).toBeInTheDocument();
    expect(countCalls(spy, WARNINGS)).toBeGreaterThanOrEqual(2);
  });

  it("treats a response that does not match the schema as an error", async () => {
    routeFetch({ ...allRoutes, [SHIFTS]: () => json(200, [{ id: "bad" }]) });
    renderMe(session());
    expect(
      await screen.findByRole("button", { name: "Try again" })
    ).toBeInTheDocument();
  });

  it("does not show clock-in until cleaners have their own", async () => {
    routeFetch(allRoutes);
    renderMe(session());
    await screen.findByText("High wind");
    expect(screen.queryByLabelText("Clock point code")).toBeNull();
  });

  it("leaves what a sign-out deletes to the host, which first checks who is here", () => {
    routeFetch(allRoutes);
    const punches = `pwa-kit.punches.${USER_ID}`;
    window.localStorage.setItem(punches, "[]");
    const onSignOut = renderMe(session());
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(punches)).toBe("[]");
  });
});

describe("punchSender", () => {
  const punch = {
    accuracyMeters: 12,
    deviceTime: "2026-12-10T10:00:00.000Z",
    key: "punch-key-0001",
    ownerId: USER_ID,
    status: "pending" as const,
    token: "site-token-01",
  };
  const ID = "aaaaaaaa-2222-4333-8444-555555555555";
  const result = (duplicate: boolean) => ({
    action: "ARRIVED",
    site_name: "Terminal",
    attendance: {
      roster_assignment_id: ID,
      user_id: USER_ID,
      employee_name: "Test Cleaner",
      department_id: "d1",
      shift_date: "2026-12-10",
      shift_code: "M",
      scheduled_start: "2026-12-10T10:00:00Z",
      scheduled_end: "2026-12-10T18:00:00Z",
    },
    punch: {
      id: ID,
      user_id: USER_ID,
      department_id: "d1",
      roster_assignment_id: ID,
      kind: "ARRIVE",
      punched_at: "2026-12-10T10:00:00Z",
      status: "PENDING",
    },
    duplicate,
  });

  it("sends the idempotency key and device time once", async () => {
    const spy = routeFetch({ [CLOCK]: () => json(200, result(false)) });
    const outcome = await punchSender(session())(punch);
    expect(countCalls(spy, CLOCK)).toBe(1);
    const request = spy.mock.calls[0]?.[0];
    expect(await request?.json()).toMatchObject({
      token: "site-token-01",
      idempotency_key: "punch-key-0001",
      device_time: "2026-12-10T10:00:00.000Z",
      location_accuracy_m: 12,
    });
    expect(outcome).toEqual({ outcome: "sent" });
  });

  it("holds back a punch made by someone else", async () => {
    const spy = routeFetch({ [CLOCK]: () => json(200, result(false)) });
    const outcome = await punchSender(session())({
      ...punch,
      ownerId: "other",
    });
    expect(outcome).toEqual({ outcome: "retry" });
    expect(countCalls(spy, CLOCK)).toBe(0);
  });

  it("reports a duplicate when the server already had the punch", async () => {
    routeFetch({ [CLOCK]: () => json(200, result(true)) });
    expect(await punchSender(session())(punch)).toEqual({
      outcome: "duplicate",
    });
  });

  it("holds the punch for a retry when the session ends on a 401", async () => {
    routeFetch({
      [CLOCK]: () => json(401, { detail: "no" }),
      "POST /api/v1/auth/sessions/refresh": () => json(401, { detail: "no" }),
    });
    expect(await punchSender(session())(punch)).toEqual({ outcome: "retry" });
  });

  it("ends the session as other work does when a fresh token is refused too", async () => {
    routeFetch({
      [CLOCK]: () => json(401, { detail: "no" }),
      [REFRESH]: () => json(200, loginBody({ accessToken: "access-two" })),
    });
    const active = session();
    expect(await punchSender(active)(punch)).toEqual({ outcome: "retry" });
    expect(active.hasSession()).toBe(false);
  });

  it("does not send when another person signs in during the renewal", async () => {
    const active = session();
    const spy = routeFetch({ [CLOCK]: () => json(200, result(false)) });
    vi.spyOn(active, "person")
      .mockReturnValueOnce({ ...PERSON })
      .mockReturnValue({ ...PERSON, id: "someone-else" });
    expect(await punchSender(active)(punch)).toEqual({ outcome: "retry" });
    expect(countCalls(spy, CLOCK)).toBe(0);
  });

  it("refuses for good on a 409 and retries on a server error", async () => {
    routeFetch({ [CLOCK]: () => json(409, { detail: "x" }) });
    expect(await punchSender(session())(punch)).toEqual({
      outcome: "rejected",
      code: "http-409",
    });
    cleanup();
    vi.unstubAllGlobals();
    routeFetch({ [CLOCK]: () => json(503, { detail: "x" }) });
    expect(await punchSender(session())(punch)).toEqual({ outcome: "retry" });
  });
});

describe("shiftTimes", () => {
  it("marks a shift that ends after midnight", () => {
    expect(shiftTimes("2026-12-11", "22:00", "06:00")).toEqual({
      ends: "6:00\u00a0am (next day)",
      starts: "11 December 10:00\u00a0pm",
    });
    expect(shiftTimes("2026-12-11", "00:00", "23:59")).toEqual({
      ends: "11:59\u00a0pm",
      starts: "11 December 12:00\u00a0am",
    });
  });
});

describe("usePunchOutbox", () => {
  const KEY = `pwa-kit.punches.${USER_ID}`;

  it("keeps a queued punch when the app is closed and opened again, for the same person only (#3822)", async () => {
    routeFetch({});
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const active = session();
    const first = renderHook(() => usePunchOutbox(active, USER_ID));
    await first.result.current?.enqueue({
      token: "terminal-code",
      accuracyMeters: 5,
    });
    first.unmount();

    // A new load of the app: nothing in memory, only what is on the phone.
    expect(window.sessionStorage.length).toBe(0);
    const reopened = renderHook(() => usePunchOutbox(session(), USER_ID));
    expect(reopened.result.current?.list()).toHaveLength(1);
    // Never the session or access token.
    const stored = window.localStorage.getItem(KEY) ?? "";
    expect(stored).not.toContain("s".repeat(43));
    expect(stored).not.toContain("access-token-one");
    // Another person on the phone starts with nothing.
    const other = renderHook(() => usePunchOutbox(session(), "someone-else"));
    expect(other.result.current?.list()).toEqual([]);
  });

  it("wipes queued punches when the session ends by itself", async () => {
    window.localStorage.setItem(KEY, "[]");
    routeFetch({
      "POST /api/v1/auth/sessions/refresh": () => json(401, { detail: "no" }),
    });
    const active = session();
    renderHook(() => usePunchOutbox(active, USER_ID));
    await expect(
      active.call(() =>
        Promise.reject(
          Object.assign(new Error("401"), {
            name: "ResponseError",
            status: 401,
            response: new Response(null, { status: 401 }),
          })
        )
      )
    ).rejects.toThrow();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("wipes a queue left by someone else on an earlier load, keeping this person's own", () => {
    window.localStorage.setItem("pwa-kit.punches.old-user", "[]");
    window.localStorage.setItem(KEY, "[]");
    renderHook(() => usePunchOutbox(session(), USER_ID));
    expect(window.localStorage.getItem("pwa-kit.punches.old-user")).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBe("[]");
  });

  it("wipes the earlier person's punches when a different person signs in", () => {
    const active = session();
    window.localStorage.setItem("pwa-kit.punches.old-user", "[]");
    const { rerender } = renderHook(
      ({ id }: { id: string }) => usePunchOutbox(active, id),
      { initialProps: { id: "old-user" } }
    );
    rerender({ id: USER_ID });
    expect(window.localStorage.getItem("pwa-kit.punches.old-user")).toBeNull();
  });

  it("does not wipe storage while rendering, only in an effect", () => {
    const active = session();
    window.localStorage.setItem("pwa-kit.punches.old-user", "[]");
    const spy = vi.spyOn(Storage.prototype, "removeItem");
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => usePunchOutbox(active, id),
      { initialProps: { id: "old-user" } }
    );
    expect(spy).not.toHaveBeenCalled();
    rerender({ id: USER_ID });
    expect(result.current?.list()).toEqual([]);
    spy.mockRestore();
  });
});
