// @vitest-environment jsdom
// A second person signs in, in another window, while the first person's session
// is still stored on the phone.
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JanitorApp } from "@/components/janitor-app";
import { keepLabelFromPath } from "@/lib/pending-label";
import { SESSION_STORAGE_KEY } from "@/lib/session";
import type { Routes } from "@/test/janitor-fetch";
import { countCalls, json, loginBody, routeFetch } from "@/test/janitor-fetch";

vi.mock("@/env", () => ({
  env: {
    API_URL: "https://api.example.test",
    AUTH_URL: "https://auth.example.test",
    SITE_URL: "https://janitor.barrels.gd",
  },
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/pwa-kit/components/barcode-camera", () => ({
  BarcodeCamera: () => null,
}));

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const LOGOUT = "POST /api/v1/auth/sessions/logout";
const REDEEM = "POST /api/v1/auth/apps/janitor/handoff/redeem";
const START = "POST /api/v1/janitorial/me/visits";
const PENDING_KEY = "barrels:sign-in:pending";
const STATE = "state-value-0123456789";
const SECOND_ID = "11111111-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const RE_STILL = /Test Cleaner is still signed in on this phone/u;
const RE_SOMEBODY = /Somebody is still signed in on this phone/u;
const RE_NOT_FINISHED = /did not finish/u;
const RE_NO_CONNECTION = /No connection/u;

const FIRST = loginBody({ accessToken: "access-first", sessionToken: "s-2" });
const SECOND = loginBody({
  accessToken: "access-second",
  email: "second@example.test",
  sessionToken: "s-second",
  userId: SECOND_ID,
});
SECOND.user.full_name = "Second Cleaner";

/** This window started a sign-in; the first person's session is on the phone. */
function comeBack(query = `?code=one-use-code-0123456789&state=${STATE}`) {
  window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
  window.sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({ state: STATE, verifier: "v".repeat(43) })
  );
  window.history.replaceState(null, "", `/${query}`);
}

function routes(overrides: Routes = {}) {
  return routeFetch({
    [LOGOUT]: () => new Response(null, { status: 204 }),
    [REDEEM]: () => json(200, SECOND),
    [REFRESH]: () => json(200, FIRST),
    "GET /api/v1/janitorial/me/photo-upload": () =>
      json(200, { organisationId: null, ready: false }),
    "GET /api/v1/janitorial/me/shift-assignments": () => json(200, []),
    "GET /api/v1/janitorial/me/visits": () => json(200, []),
    ...overrides,
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("a second sign-in on a shared phone", () => {
  it("records work made in that window under the person who just signed in", async () => {
    comeBack();
    keepLabelFromPath("/a/v1.a7.sig");
    const startedAs: (string | null)[] = [];
    routes({
      [START]: (request) => {
        startedAs.push(request.headers.get("Authorization"));
        return json(422, { detail: "no" });
      },
    });
    render(<JanitorApp />);

    await waitFor(() => expect(startedAs).toHaveLength(1));
    expect(startedAs).toEqual(["Bearer access-second"]);
  });

  it("replaces the first person's session and ends it on the server", async () => {
    comeBack();
    const ended: unknown[] = [];
    const spy = routes({
      [LOGOUT]: async (request) => {
        ended.push(await request.json());
        return new Response(null, { status: 204 });
      },
    });
    render(<JanitorApp />);

    await screen.findByRole("heading", { name: "Today" });
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
    expect(ended).toEqual([{ session_token: "s-1" }]);
    expect(countCalls(spy, REDEEM)).toBe(1);
    expect(countCalls(spy, REFRESH)).toBe(0);
  });

  it("signs the second person in even when the old session cannot be ended", async () => {
    comeBack();
    routes({ [LOGOUT]: () => Promise.reject(new TypeError("offline")) });
    render(<JanitorApp />);

    await screen.findByRole("heading", { name: "Today" });
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
  });

  it("keeps the same person's waiting work when they sign in twice", async () => {
    comeBack();
    const kept = `janitor.work.${FIRST.user.id}`;
    const job = {
      key: "k",
      kind: "scan",
      ownerId: FIRST.user.id,
      payload: { qrToken: "v1.a7.sig", type: "scan" },
      status: "pending",
      storedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(kept, JSON.stringify([job]));
    routes({
      [REDEEM]: () => json(200, { ...FIRST, session_token: "s-again" }),
      [START]: () => Promise.reject(new TypeError("offline")),
    });
    render(<JanitorApp />);

    await screen.findByRole("heading", { name: "Today" });
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-again");
    expect(window.localStorage.getItem(kept)).toContain("v1.a7.sig");
  });

  it.each([
    [
      "expired or already used",
      () => json(400, { detail: "no" }),
      RE_NOT_FINISHED,
    ],
    [
      "without a connection",
      () => Promise.reject(new TypeError("offline")),
      RE_NO_CONNECTION,
    ],
  ])(
    "says so at sign-in when it is refused: %s",
    async (_why, redeem, words) => {
      comeBack();
      const spy = routes({ [REDEEM]: redeem });
      render(<JanitorApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(words);
      expect(
        screen.getByRole("heading", { name: "Sign in to Janitor" })
      ).toBeInTheDocument();
      // Nobody was signed out either: the first person's own window goes on.
      expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-2");
      expect(countCalls(spy, LOGOUT)).toBe(0);
    }
  );

  it("says so when the sign-in site sends this window's own attempt back refused", async () => {
    comeBack(`?error=access_denied&state=${STATE}`);
    const spy = routes();
    render(<JanitorApp />);

    expect(await screen.findByText(RE_NOT_FINISHED)).toBeInTheDocument();
    expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
    expect(countCalls(spy, REDEEM)).toBe(0);
  });

  it("offers to sign the first person out after a failed sign-in", async () => {
    comeBack();
    const spy = routes({ [REDEEM]: () => json(400, { detail: "no" }) });
    render(<JanitorApp navigate={vi.fn()} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Sign Test Cleaner out" })
    );
    await waitFor(() => expect(screen.queryByText(RE_STILL)).toBeNull());
    expect(countCalls(spy, LOGOUT)).toBe(1);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("cannot name the first person without a connection, and still says so", async () => {
    comeBack();
    const offline = () => Promise.reject(new TypeError("offline"));
    routes({ [REDEEM]: offline, [REFRESH]: offline });
    render(<JanitorApp />);

    expect(
      await screen.findByRole("button", { name: "Sign them out" })
    ).toBeInTheDocument();
    expect(screen.getByText(RE_SOMEBODY)).toBeInTheDocument();
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-1");
  });

  it("ignores the same address opened again", async () => {
    comeBack();
    routes();
    render(<JanitorApp />);
    await screen.findByRole("heading", { name: "Today" });
    cleanup();

    window.history.replaceState(
      null,
      "",
      `/?code=one-use-code-0123456789&state=${STATE}`
    );
    const spy = routes({ [REFRESH]: () => json(200, SECOND) });
    render(<JanitorApp />);
    await screen.findByRole("heading", { name: "Today" });
    expect(countCalls(spy, REDEEM)).toBe(0);
    expect(countCalls(spy, LOGOUT)).toBe(0);
    expect(window.location.search).toBe("");
  });

  describe("with work of the first person still waiting", () => {
    const KEPT = `janitor.work.${FIRST.user.id}`;
    const REPORT = "POST /api/v1/janitorial/me/problems";

    /** `count` reports that wait to be sent. */
    function keepReports(count: number) {
      const jobs = Array.from({ length: count }, (_, index) => ({
        key: `k-${index}`,
        kind: "report",
        ownerId: FIRST.user.id,
        payload: {
          areaId: 7,
          areaName: "Washroom 1",
          category: "spill",
          description: `Report ${index}`,
          type: "report",
        },
        status: "pending",
        storedAt: new Date().toISOString(),
      }));
      window.localStorage.setItem(KEPT, JSON.stringify(jobs));
    }

    /** The server takes the first `taken` reports; after that there is no signal. */
    function signalFor(taken: number, overrides: Routes = {}) {
      const sentAs: (string | null)[] = [];
      const ended: string[] = [];
      const spy = routes({
        [LOGOUT]: async (request) => {
          const body = (await request.json()) as { session_token: string };
          ended.push(body.session_token);
          return new Response(null, { status: 204 });
        },
        [REPORT]: (request) => {
          if (sentAs.length >= taken) {
            return Promise.reject(new TypeError("offline"));
          }
          sentAs.push(request.headers.get("Authorization"));
          return json(201, {
            areaCode: "a7",
            areaId: 7,
            areaName: "Washroom 1",
            category: "spill",
            description: "Report",
            id: "11111111-2222-4333-8444-555555555555",
            photos: [],
            reportedAt: "2026-12-10T10:00:00Z",
            resolvedAt: null,
            status: "open",
          });
        },
        ...overrides,
      });
      return { ended, sentAs, spy };
    }

    const waiting = () =>
      (JSON.parse(window.localStorage.getItem(KEPT) ?? "[]") as unknown[])
        .length;

    it("sends all of it as the first person, then opens as the second", async () => {
      comeBack();
      keepReports(2);
      const { ended, sentAs } = signalFor(2);
      render(<JanitorApp />);

      await screen.findByRole("heading", { name: "Today" });
      expect(sentAs).toEqual(["Bearer access-first", "Bearer access-first"]);
      expect(ended).toEqual(["s-2"]);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
    });

    it("asks when the signal goes in the middle, and deletes the rest only on 'go on'", async () => {
      comeBack();
      keepReports(4);
      const { ended, sentAs } = signalFor(1);
      render(<JanitorApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "3 waiting to send for Test Cleaner. Signing in as Second Cleaner deletes it."
      );
      expect(sentAs).toHaveLength(1);
      expect(waiting()).toBe(3);
      expect(ended).toEqual([]);
      fireEvent.click(
        screen.getByRole("button", { name: "Go on as Second Cleaner" })
      );
      await screen.findByRole("heading", { name: "Today" });
      expect(waiting()).toBe(0);
      expect(ended).toEqual(["s-2"]);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
    });

    it("asks about a report the server refused and its owner has not dismissed", async () => {
      comeBack();
      keepReports(2);
      const { ended } = signalFor(0, {
        [REPORT]: () => json(422, { detail: "no" }),
      });
      render(<JanitorApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "2 refused for Test Cleaner, who may not have seen that yet. Signing in as Second Cleaner deletes it."
      );
      expect(waiting()).toBe(2);
      expect(ended).toEqual([]);
    });

    it("keeps everything on 'stay' and ends the second person's session", async () => {
      comeBack();
      keepReports(3);
      const { ended } = signalFor(0);
      render(<JanitorApp />);

      fireEvent.click(
        await screen.findByRole("button", { name: "Stay with Test Cleaner" })
      );
      await screen.findByRole("heading", { name: "Today" });
      fireEvent.click(screen.getByRole("button", { name: "Me" }));
      expect(await screen.findByText("Test Cleaner")).toBeInTheDocument();
      expect(ended).toEqual(["s-second"]);
      expect(waiting()).toBe(3);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-2");
    });

    it("asks without a name when there is no signal at all, and keeps the work", async () => {
      comeBack();
      keepReports(1);
      signalFor(0, {
        [REFRESH]: () => Promise.reject(new TypeError("offline")),
      });
      render(<JanitorApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "1 waiting to send for the person before you."
      );
      expect(waiting()).toBe(1);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-1");
    });

    it("leaves the first person signed in when the window closes while it asks", async () => {
      comeBack();
      keepReports(1);
      signalFor(0);
      const view = render(<JanitorApp />);
      await screen.findByRole("alert");
      view.unmount();

      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-2");
      expect(waiting()).toBe(1);
      const kept = JSON.stringify([
        { ...window.localStorage },
        { ...window.sessionStorage },
      ]);
      expect(kept).not.toContain("s-second");
      expect(kept).not.toContain("access-second");
    });

    it("asks after ten seconds when an answer does not come", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        comeBack();
        keepReports(1);
        const { spy } = signalFor(0, {
          [REPORT]: () => new Promise<Response>(() => undefined),
        });
        render(<JanitorApp />);
        await waitFor(() => expect(countCalls(spy, REPORT)).toBe(1));
        expect(screen.queryByRole("alert")).toBeNull();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await screen.findByRole("alert")).toHaveTextContent(
          "1 waiting to send"
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
