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
import { grenadaDates } from "@/lib/cleaner-api";
import { keepLabelFromPath } from "@/lib/pending-label";
import { indexedDbPhotos } from "@/lib/photo-store";
import { FRESH_SIGN_IN_KEY, SESSION_STORAGE_KEY } from "@/lib/session";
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
const UPLOADS = "POST /api/v1/storage/uploads";
const SIGN_IN = "Sign in with Barrels";
const TICKET = {
  expires_at: "2099-01-01T00:00:00Z",
  headers: {},
  id: "55555555-2222-4333-8444-555555555555",
  max_bytes: 1000,
  method: "PUT",
  url: "https://storage.example.test/put",
};
const RE_FIRSTS =
  /Test Cleaner|Report \d|Washroom 1|waiting to send|not accepted|Dismiss/u;
const RE_NOBODY_OUT = /Nobody was signed out/u;
const LABEL = "janitor.label";
const RE_SAVED = /is saved as done/u;
const RE_WAITS = /waiting to send/u;
const RE_OPEN = /Washroom 1/u;
const RE_REPORT = /Report a problem/u;
const RE_SPILL = /Spill/u;
const RE_SEND = /^Send/u;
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

describe("work that waited too long", () => {
  const KEPT = `janitor.work.${FIRST.user.id}`;
  const HOUR = 3_600_000;
  const visit = {
    areaCode: "a7",
    areaId: 7,
    areaName: "Washroom 1",
    completedAt: null,
    id: "66666666-2222-4333-8444-555555555555",
    shiftAssignmentId: "44444444-2222-4333-8444-555555555555",
    startedAt: new Date().toISOString(),
  };
  const job = (ownerId: string, areaName: string, hoursAgo: number) => ({
    key: areaName,
    kind: "complete",
    ownerId,
    payload: { areaName, type: "complete", visitId: visit.id },
    status: "pending",
    storedAt: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
  });

  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Marks the area done without signal; the app is then on screen. */
  async function saveWithoutSignal() {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    routes({ "GET /api/v1/janitorial/me/visits": () => json(200, [visit]) });
    render(<JanitorApp />);
    fireEvent.click(await screen.findByRole("button", { name: RE_OPEN }));
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    await screen.findByText(RE_SAVED);
    expect(screen.getByText(RE_WAITS)).toBeInTheDocument();
  }

  function expectTold() {
    expect(screen.getByText("Not sent")).toBeInTheDocument();
    expect(screen.getByText("Washroom 1 marked done")).toBeInTheDocument();
    expect(screen.queryByText(RE_SAVED)).toBeNull();
    expect(screen.queryByText(RE_WAITS)).toBeNull();
    expect(window.localStorage.getItem(KEPT) ?? "[]").toBe("[]");
  }

  it("says what was dropped and not sent when the app is shown again", async () => {
    await saveWithoutSignal();
    vi.setSystemTime(Date.now() + 13 * HOUR);
    fireEvent(document, new Event("visibilitychange"));
    expectTold();
    // It stays on every tab until the person has read it.
    fireEvent.click(screen.getByRole("button", { name: "Reports" }));
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByText("Not sent")).toBeNull();
  });

  it("says so too when the signal returns to an app that stayed open", async () => {
    await saveWithoutSignal();
    vi.setSystemTime(Date.now() + 13 * HOUR);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    fireEvent(window, new Event("online"));
    await screen.findByText("Not sent");
    expectTold();
  });

  it("keeps the line of work that still waits", async () => {
    await saveWithoutSignal();
    vi.setSystemTime(Date.now() + 11 * HOUR);
    fireEvent(document, new Event("visibilitychange"));
    expect(screen.queryByText("Not sent")).toBeNull();
    expect(screen.getByText(RE_SAVED)).toBeInTheDocument();
    expect(screen.getByText(RE_WAITS)).toBeInTheDocument();
  });

  it("tells a new start only of the work of the person who opens it", async () => {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    window.localStorage.setItem(
      KEPT,
      JSON.stringify([job(FIRST.user.id, "Washroom 1", 13)])
    );
    window.localStorage.setItem(
      `janitor.work.${SECOND_ID}`,
      JSON.stringify([job(SECOND_ID, "Lobby", 13)])
    );
    routes();
    render(<JanitorApp />);
    await screen.findByText("Not sent");
    expectTold();
    expect(document.body).not.toHaveTextContent("Lobby");
  });

  const NOT_SENT = `janitor.not-sent.${FIRST.user.id}`;

  /** The app opened on this phone by one person, who then closes it. */
  async function opened(login: typeof FIRST, look: () => Promise<void> | void) {
    window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    routes({ [REFRESH]: () => json(200, login) });
    const view = render(<JanitorApp />);
    await screen.findByRole("heading", { name: "Today" });
    await look();
    view.unmount();
  }
  function keepOld() {
    const report = {
      ...job(FIRST.user.id, "Washroom 1", 13),
      key: "r",
      payload: {
        areaId: 7,
        areaName: "Lobby",
        category: "spill",
        description: "Private words",
        type: "report",
      },
    };
    window.localStorage.setItem(
      KEPT,
      JSON.stringify([job(FIRST.user.id, "Washroom 1", 13), report])
    );
  }

  it("tells the owner who signs in after their session ended", async () => {
    keepOld();
    routes();
    const view = render(<JanitorApp />);
    await screen.findByRole("button", { name: SIGN_IN });
    expect(screen.queryByText("Not sent")).toBeNull();
    view.unmount();
    await opened(FIRST, expectTold);
  });

  it("tells the owner after another person opened the app first and saw nothing", async () => {
    keepOld();
    await opened(SECOND, () => {
      expect(screen.queryByText("Not sent")).toBeNull();
      expect(document.body).not.toHaveTextContent("Washroom 1");
    });
    await opened(FIRST, expectTold);
  });

  it("still tells after a reload before OK, and not after it", async () => {
    keepOld();
    await opened(FIRST, expectTold);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("Private");
    await opened(FIRST, async () => {
      expectTold();
      fireEvent.click(screen.getByRole("button", { name: "OK" }));
      // The screen may start to listen a moment after it is up.
      await waitFor(() => expect(screen.queryByText("Not sent")).toBeNull());
    });
    expect(window.localStorage.getItem(NOT_SENT)).toBeNull();
    await opened(FIRST, () =>
      expect(screen.queryByText("Not sent")).toBeNull()
    );
  });

  it("forgets the notice of anybody after seven days", async () => {
    keepOld();
    await opened(SECOND, () => undefined);
    expect(window.localStorage.getItem(NOT_SENT)).not.toBeNull();
    vi.setSystemTime(Date.now() + 7 * 24 * HOUR);
    await opened(SECOND, () => undefined);
    expect(window.localStorage.getItem(NOT_SENT)).toBeNull();
  });

  it("does not call work unsent while its answer is on the way", async () => {
    await saveWithoutSignal();
    let answer: (response: Response) => void = () => undefined;
    const spy = routes({
      [`POST /api/v1/janitorial/me/visits/${visit.id}/complete`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    fireEvent(window, new Event("online"));
    await waitFor(() =>
      expect(
        countCalls(
          spy,
          `POST /api/v1/janitorial/me/visits/${visit.id}/complete`
        )
      ).toBe(1)
    );
    vi.setSystemTime(Date.now() + 13 * HOUR);
    fireEvent(document, new Event("visibilitychange"));
    answer(json(200, { ...visit, completedAt: new Date().toISOString() }));
    await waitFor(() => expect(screen.queryByText(RE_WAITS)).toBeNull());
    expect(screen.queryByText("Not sent")).toBeNull();
    expect(window.localStorage.getItem(NOT_SENT)).toBeNull();
  });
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

  it("says so when the window is reloaded before the sign-in is finished", async () => {
    comeBack();
    routes({ [REDEEM]: () => new Promise<Response>(() => undefined) });
    const view = render(<JanitorApp />);
    view.unmount();
    render(<JanitorApp />);

    expect(await screen.findByText(RE_NOT_FINISHED)).toBeInTheDocument();
    expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Today" })).toBeNull();
  });

  it.each([
    ["refused", () => json(400, { detail: "no" }), 1],
    ["interrupted", () => new Promise<Response>(() => undefined), 2],
  ] as const)(
    "does not start the first person's visit from a label after a %s sign-in",
    async (_name, redeem, opens) => {
      comeBack();
      keepLabelFromPath("/a/v1.a7.sig");
      const spy = routes({ [REDEEM]: redeem });
      const views = [render(<JanitorApp />)];
      if (opens === 2) {
        views[0]?.unmount();
        views.push(render(<JanitorApp />));
      }
      await screen.findByText(RE_STILL);
      expect(window.sessionStorage.getItem(LABEL)).toBeNull();
      views.at(-1)?.unmount();
      // Reloaded: the first person goes on.
      render(<JanitorApp />);
      await screen.findByRole("heading", { name: "Today" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(countCalls(spy, START)).toBe(0);
    }
  );

  describe("in the first person's own window, open meanwhile", () => {
    const KEPT = `janitor.work.${FIRST.user.id}`;
    const REPORT = "POST /api/v1/janitorial/me/problems";

    /** Opens it as the first person; the second one signs in elsewhere after. */
    async function open(overrides: Routes = {}) {
      window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
      let signedIn = FIRST;
      const spy = routes({
        [REFRESH]: () => json(200, signedIn),
        ...overrides,
      });
      render(<JanitorApp navigate={vi.fn()} />);
      await screen.findByRole("heading", { name: "Today" });
      signedIn = SECOND;
      window.localStorage.setItem(SESSION_STORAGE_KEY, "s-second-0");
      return spy;
    }

    it("signs nobody out for the first person's button, and shows who is here", async () => {
      const spy = await open();
      const job = {
        key: "k",
        kind: "scan",
        ownerId: FIRST.user.id,
        payload: { qrToken: "x", type: "scan" },
        status: "rejected",
        storedAt: new Date().toISOString(),
      };
      window.localStorage.setItem(KEPT, JSON.stringify([job]));
      fireEvent.click(screen.getByRole("button", { name: "Me" }));
      fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

      expect(
        await screen.findByText("Second Cleaner signed in on this phone.")
      ).toBeInTheDocument();
      expect(countCalls(spy, LOGOUT)).toBe(0);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
      expect(window.localStorage.getItem(KEPT)).toContain('"k"');
    });

    it("signs nobody out without an answer to who is here, and says so", async () => {
      let signal = true;
      const spy = await open({
        [REFRESH]: () =>
          signal ? json(200, FIRST) : Promise.reject(new TypeError("offline")),
      });
      signal = false;
      fireEvent.click(screen.getByRole("button", { name: "Me" }));
      fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

      expect(await screen.findByText(RE_NOBODY_OUT)).toBeInTheDocument();
      expect(countCalls(spy, LOGOUT)).toBe(0);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe(
        "s-second-0"
      );
    });

    it("keeps a scan that meets a 401 for the person who made it", async () => {
      const startedAs: (string | null)[] = [];
      await open({
        [START]: (request) => {
          startedAs.push(request.headers.get("Authorization"));
          return json(401, { detail: "no" });
        },
      });
      fireEvent.click(screen.getByRole("button", { name: "Reports" }));
      keepLabelFromPath("/a/v1.a7.sig");
      fireEvent.click(screen.getByRole("button", { name: "Today" }));

      expect(
        await screen.findByText("Second Cleaner signed in on this phone.")
      ).toBeInTheDocument();
      await waitFor(() =>
        expect(window.localStorage.getItem(KEPT)).toContain('"scan"')
      );
      expect(startedAs).toEqual(["Bearer access-first"]);
    });

    it("keeps a 'done' that meets a 401 for the person who tapped it", async () => {
      const id = "66666666-2222-4333-8444-555555555555";
      const visit = {
        areaCode: "a7",
        areaId: 7,
        areaName: "Washroom 1",
        completedAt: null,
        id,
        shiftAssignmentId: "44444444-2222-4333-8444-555555555555",
        startedAt: new Date().toISOString(),
      };
      await open({
        "GET /api/v1/janitorial/me/visits": () => json(200, [visit]),
        [`POST /api/v1/janitorial/me/visits/${id}/complete`]: () =>
          json(401, { detail: "no" }),
      });
      fireEvent.click(await screen.findByRole("button", { name: RE_OPEN }));
      fireEvent.click(screen.getByRole("button", { name: "Done here" }));

      expect(
        await screen.findByText("Second Cleaner signed in on this phone.")
      ).toBeInTheDocument();
      await waitFor(() =>
        expect(window.localStorage.getItem(KEPT)).toContain('"complete"')
      );
    });

    it("sends a report that meets a 401 only as its writer, and keeps it for them", async () => {
      const sentAs: (string | null)[] = [];
      const shift = {
        areas: [{ buildingId: 1, code: "a7", id: 7, name: "Washroom 1" }],
        endsAt: "23:59",
        id: "44444444-2222-4333-8444-555555555555",
        note: null,
        shiftName: "Day",
        startsAt: "00:00",
        workDate: grenadaDates(new Date()).today,
        zoneId: 1,
        zoneName: "Terminal",
      };
      await open({
        "GET /api/v1/janitorial/me/problems": () => json(200, []),
        "GET /api/v1/janitorial/me/shift-assignments": () => json(200, [shift]),
        [REPORT]: (request) => {
          sentAs.push(request.headers.get("Authorization"));
          return json(401, { detail: "no" });
        },
      });
      fireEvent.click(screen.getByRole("button", { name: "Reports" }));
      fireEvent.click(await screen.findByRole("button", { name: RE_REPORT }));
      fireEvent.click(await screen.findByText(RE_SPILL));
      fireEvent.click(await screen.findByRole("button", { name: RE_SEND }));

      expect(
        await screen.findByText("Second Cleaner signed in on this phone.")
      ).toBeInTheDocument();
      await waitFor(() =>
        expect(window.localStorage.getItem(KEPT)).toContain('"report"')
      );
      expect(sentAs).toEqual(["Bearer access-first"]);
    });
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

    const THIRD = "janitor.work.person-c";

    /** One more job of somebody, stored by another window. */
    function add(at: string, key: string, status = "pending") {
      const jobs = JSON.parse(window.localStorage.getItem(at) ?? "[]");
      const ownerId = at.slice("janitor.work.".length);
      const payload = { qrToken: "v1.a7.sig", type: "scan" };
      const storedAt = new Date().toISOString();
      window.localStorage.setItem(
        at,
        JSON.stringify([
          ...jobs,
          { key, kind: "scan", ownerId, payload, status, storedAt },
        ])
      );
    }
    const keysAt = (at: string) =>
      JSON.parse(window.localStorage.getItem(at) ?? "[]").map(
        (job: { key: string }) => job.key
      );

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
        "2 not accepted for Test Cleaner. Signing in as Second Cleaner deletes it."
      );
      expect(waiting()).toBe(2);
      expect(ended).toEqual([]);
    });

    it("keeps everything on 'stay', ends the second person's session and opens the signed-out page", async () => {
      comeBack();
      keepReports(3);
      const { ended } = signalFor(0);
      const navigate = vi.fn();
      render(<JanitorApp navigate={navigate} />);

      fireEvent.click(
        await screen.findByRole("button", { name: "Stay with Test Cleaner" })
      );
      // That page ends their Barrels sign-in in this browser with one tap.
      await waitFor(() =>
        expect(navigate).toHaveBeenCalledWith(
          "https://auth.example.test/signed-out?app=janitor&device=1"
        )
      );
      expect(ended).toEqual(["s-second"]);
      expect(waiting()).toBe(3);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-2");
      // Back from it, the first person goes on.
      fireEvent.click(
        screen.getByRole("button", { name: "Go on as Test Cleaner" })
      );
      await screen.findByRole("heading", { name: "Today" });
      fireEvent.click(screen.getByRole("button", { name: "Me" }));
      expect(await screen.findByText("Test Cleaner")).toBeInTheDocument();
    });

    it("never shows or sends the first person's later work to the second", async () => {
      comeBack();
      const { spy } = signalFor(0, {
        [LOGOUT]: () => {
          keepReports(2);
          add(KEPT, "refused", "rejected");
          return new Response(null, { status: 204 });
        },
      });
      render(<JanitorApp />);
      await screen.findByRole("heading", { name: "Today" });
      window.dispatchEvent(new Event("online"));
      for (const tab of ["Reports", "Me", "Today"]) {
        fireEvent.click(screen.getByRole("button", { name: tab }));
        await waitFor(() =>
          expect(screen.getByRole("button", { name: tab })).toHaveAttribute(
            "aria-current",
            "page"
          )
        );
        expect(document.body).not.toHaveTextContent(RE_FIRSTS);
      }
      expect(countCalls(spy, REPORT)).toBe(0);
      expect(countCalls(spy, START)).toBe(0);
      expect(keysAt(KEPT)).toEqual(["k-0", "k-1", "refused"]);
    });

    it("asks without a name when there is no signal at all, and keeps the work", async () => {
      comeBack();
      keepReports(1);
      signalFor(0, {
        [REFRESH]: () => Promise.reject(new TypeError("offline")),
      });
      render(<JanitorApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "1 waiting to send, this phone cannot say for whom."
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

    it("still asks when the first person's session is refused, and keeps the work", async () => {
      comeBack();
      keepReports(2);
      signalFor(0, { [REFRESH]: () => json(401, { detail: "no" }) });
      render(<JanitorApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "2 waiting to send, this phone cannot say for whom. Signing in as Second Cleaner deletes it."
      );
      expect(waiting()).toBe(2);
      fireEvent.click(
        screen.getByRole("button", {
          name: "Keep it, do not sign in as Second Cleaner",
        })
      );
      expect(
        await screen.findByRole("button", { name: SIGN_IN })
      ).toBeInTheDocument();
      expect(waiting()).toBe(2);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    });

    it("counts everybody but the person who signs in, each apart, and deletes just that", async () => {
      comeBack();
      keepReports(1);
      add(THIRD, "c-1");
      add(THIRD, "c-2", "rejected");
      add(`janitor.work.${SECOND_ID}`, "own");
      signalFor(0, {
        [START]: () => Promise.reject(new TypeError("offline")),
        [LOGOUT]: () => {
          // Made in the first person's own window after the answer.
          add(KEPT, "late");
          return new Response(null, { status: 204 });
        },
      });
      render(<JanitorApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "1 waiting to send for Test Cleaner. 1 waiting to send, this phone cannot say for whom. 1 not accepted, this phone cannot say for whom."
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Go on as Second Cleaner" })
      );
      await screen.findByRole("heading", { name: "Today" });
      expect(keysAt(KEPT)).toEqual(["late"]);
      expect(keysAt(THIRD)).toEqual([]);
      expect(keysAt(`janitor.work.${SECOND_ID}`)).toEqual(["own"]);
    });

    it("keeps work that arrives when nothing waited at first", async () => {
      comeBack();
      signalFor(0, {
        [LOGOUT]: () => {
          add(KEPT, "late");
          return new Response(null, { status: 204 });
        },
      });
      render(<JanitorApp />);
      await screen.findByRole("heading", { name: "Today" });
      expect(keysAt(KEPT)).toEqual(["late"]);
    });

    it("says everything that signing an unknown person out deletes, under no one name", async () => {
      comeBack();
      keepReports(2);
      add(THIRD, "c-1", "rejected");
      const offline = () => Promise.reject(new TypeError("offline"));
      signalFor(0, { [REDEEM]: offline, [REFRESH]: offline });
      render(<JanitorApp navigate={vi.fn()} />);

      const button = await screen.findByRole("button", {
        name: "Sign them out",
      });
      expect(
        screen.getByText(
          "2 waiting to send, this phone cannot say for whom. 1 not accepted, this phone cannot say for whom. Signing them out deletes it."
        )
      ).toBeInTheDocument();
      fireEvent.click(button);
      await waitFor(() => expect(waiting()).toBe(0));
      expect(keysAt(THIRD)).toEqual([]);
    });

    it("does not start a visit from the second person's label after 'stay'", async () => {
      comeBack();
      keepReports(1);
      keepLabelFromPath("/a/v1.a7.sig");
      const { spy } = signalFor(0);
      render(<JanitorApp navigate={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Stay with Test Cleaner" })
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Go on as Test Cleaner" })
      );
      expect(window.sessionStorage.getItem(LABEL)).toBeNull();
      await screen.findByRole("heading", { name: "Today" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(countCalls(spy, START)).toBe(0);
    });

    it("asks for a fresh sign-in from the question on, until somebody goes on", async () => {
      comeBack();
      keepReports(1);
      signalFor(0);
      render(<JanitorApp />);
      await screen.findByRole("alert");
      expect(window.localStorage.getItem(FRESH_SIGN_IN_KEY)).toBe("1");
      fireEvent.click(
        screen.getByRole("button", { name: "Go on as Second Cleaner" })
      );
      await screen.findByRole("heading", { name: "Today" });
      expect(window.localStorage.getItem(FRESH_SIGN_IN_KEY)).toBeNull();
    });

    it("asks for a fresh sign-in after 'stay', also once the first person's session was renewed", async () => {
      comeBack();
      keepReports(1);
      signalFor(0);
      const first = render(<JanitorApp navigate={vi.fn()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Stay with Test Cleaner" })
      );
      // The signed-out page is left without a tap.
      await screen.findByRole("button", { name: "Go on as Test Cleaner" });
      first.unmount();
      // Opened again: the stored session is renewed. Then the server ends it.
      const again = render(<JanitorApp />);
      await screen.findByRole("heading", { name: "Today" });
      again.unmount();
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
      const navigate = vi.fn();
      render(<JanitorApp navigate={navigate} />);
      fireEvent.click(await screen.findByRole("button", { name: SIGN_IN }));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(navigate.mock.calls[0]?.[0]).toContain("prompt=login");
    });

    it.each([
      ["a refusal", () => json(401, { detail: "no" })],
      ["leave to send", () => json(201, TICKET)],
    ])(
      "stops a slow photo of the first person for good after 'go on', when the answer is %s",
      async (_name, late) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
          comeBack();
          // jsdom has no IndexedDB.
          vi.spyOn(indexedDbPhotos, "get").mockResolvedValue({
            blob: new Blob(["x"], { type: "image/jpeg" }),
            id: "blob-1",
            ownerId: FIRST.user.id,
            storedAt: new Date().toISOString(),
          });
          const payload = {
            areaName: "Washroom 1",
            blobId: "blob-1",
            organisationId: "22222222-2222-4333-8444-555555555555",
            target: {
              id: "33333333-2222-4333-8444-555555555555",
              kind: "visit",
            },
            type: "photo",
          };
          window.localStorage.setItem(
            KEPT,
            JSON.stringify([
              {
                key: "p",
                kind: "photo",
                ownerId: FIRST.user.id,
                payload,
                status: "pending",
                storedAt: new Date().toISOString(),
              },
            ])
          );
          let answer: (response: Response) => void = () => undefined;
          const calls: string[] = [];
          const note = (request: Request) => {
            calls.push(
              `${new URL(request.url).pathname} ${request.headers.get("Authorization")}`
            );
          };
          signalFor(0, {
            [UPLOADS]: (request) => {
              note(request);
              return new Promise<Response>((resolve) => {
                answer = resolve;
              });
            },
          });
          render(<JanitorApp />);
          await waitFor(() => expect(calls).toHaveLength(1));
          await vi.advanceTimersByTimeAsync(10_000);
          fireEvent.click(
            await screen.findByRole("button", {
              name: "Go on as Second Cleaner",
            })
          );
          await screen.findByRole("heading", { name: "Today" });
          const spy = vi.mocked(fetch);
          const before = spy.mock.calls.length;
          // The first step answers at last.
          answer(late());
          await vi.advanceTimersByTimeAsync(5000);
          const later = spy.mock.calls
            .slice(before)
            .map(([request]) => (request as Request).url);
          expect(later.filter((url) => url.includes("storage"))).toEqual([]);
          expect(calls).toEqual([
            "/api/v1/storage/uploads Bearer access-first",
          ]);
          expect(keysAt(KEPT)).toEqual([]);
        } finally {
          vi.restoreAllMocks();
          vi.useRealTimers();
        }
      }
    );

    it("asks after ten seconds when another window is still sending, and sends nothing later", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let give: () => void = () => undefined;
      const locks = {
        request: async (name: string, task: () => Promise<unknown>) => {
          if (name === KEPT) {
            await new Promise<void>((resolve) => {
              give = resolve;
            });
          }
          return await task();
        },
      };
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: locks,
      });
      try {
        comeBack();
        keepReports(1);
        const { spy } = signalFor(1);
        render(<JanitorApp />);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await screen.findByRole("alert")).toHaveTextContent(
          "1 waiting to send"
        );
        give();
        await vi.advanceTimersByTimeAsync(100);
        expect(countCalls(spy, REPORT)).toBe(0);
      } finally {
        Reflect.deleteProperty(navigator, "locks");
        vi.useRealTimers();
      }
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
