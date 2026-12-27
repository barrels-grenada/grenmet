// @vitest-environment jsdom
// A second person signs in, in another window, while the first person's session
// is still stored on the phone (ADR-0086, the rules on a shared phone).
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BusApp } from "@/components/bus-app";
import { momentOn, noteServerTime, timeNow } from "@/lib/clock";
import { board, driverRuns, TUESDAY, timetable } from "@/test/bus-data";
import { countCalls, json, loginBody } from "@/test/bus-fetch";
import { busServer } from "@/test/bus-server";

const env = vi.hoisted(() => ({
  API_URL: "https://api.example.test" as string | null,
  AUTH_URL: "https://auth.example.test",
  OFFLINE_SHELL: false,
  SITE_URL: "https://bus.barrels.gd",
}));
vi.mock("@/env", () => ({ env }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const MARKS = "POST /api/v1/transport/me/run-steps";
const REDEEM = "POST /api/v1/auth/apps/bus/handoff/redeem";
const REFRESH = "POST /api/v1/auth/sessions/refresh";
const PENDING_KEY = "barrels:sign-in:pending";
const STATE = "state-value-0123456789";
const FIRST_ID = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const SECOND_ID = "1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9";
const FIRST_WORK = `bus.work.${FIRST_ID}`;
const SECOND_WORK = `bus.work.${SECOND_ID}`;
const THIRD_WORK = "bus.work.person-c";
const SESSION = "bus.session";
const FRESH = "bus.fresh-sign-in";
const SIGN_IN = "Sign in with Barrels";
const GO_ON = "Go on as Second Person";
const STAY = "Stay with Test Person";
const HOUR = 3_600_000;

const FIRST = { accessToken: "access-first", sessionToken: "s-first-2" };
const SECOND = {
  accessToken: "access-second",
  email: "second@example.test",
  fullName: "Second Person",
  sessionToken: "s-second",
  userId: SECOND_ID,
};

const RE_STILL = /Test Person is still signed in on this phone/u;
const RE_SOMEBODY = /Somebody is still signed in on this phone/u;
const RE_NOT_FINISHED = /did not finish/u;
const RE_NO_CONNECTION = /No connection\. Check the signal/u;
const RE_NOBODY_OUT = /Nobody was signed out/u;
const RE_SECOND_HERE = /Second Person signed in on this phone/u;
const RE_NEVER_SENT = /never sent/u;
const RE_WAITING = /waiting to send/u;
const RE_START = /Start this run/u;
const RE_PALM_ROW = /Palm Row/u;

const offline = () => Promise.reject(new TypeError("offline"));
const down = () => json(503, {});

/** This window started a sign-in; the first person's session is on the phone. */
function comeBack(query = `?code=one-use-code-0123456789&state=${STATE}`) {
  window.localStorage.setItem(SESSION, "s-first");
  window.localStorage.setItem("bus.owner", FIRST_ID);
  startedHere(query);
}

function startedHere(query = `?code=one-use-code-0123456789&state=${STATE}`) {
  window.sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({ state: STATE, verifier: "v".repeat(43) })
  );
  window.history.replaceState(null, "", `/${query}`);
}

function serve(over: Partial<Parameters<typeof busServer>[0]> = {}) {
  return busServer({
    board: () => board(),
    redeem: () => json(200, loginBody(SECOND)),
    runs: () => driverRuns(),
    signedIn: FIRST,
    timetable: timetable(),
    ...over,
  });
}

const start = {
  label: "Start of the 4:10 am run",
  mark: {
    madeAt: momentOn(TUESDAY, "04:01").toISOString(),
    runId: 11,
    step: "start",
    stopId: null,
    stopSequence: null,
  },
  type: "mark",
};
const checkIn = {
  day: TUESDAY,
  label: "Check-in on Route 1,",
  madeAt: momentOn(TUESDAY, "04:02").toISOString(),
  stopId: 4,
  tripId: 7,
  type: "check-in",
};

/** One more job of somebody, as another window stores it. */
function add(
  at: string,
  key: string,
  {
    hoursAgo = 0,
    payload = start as object,
    status = "pending",
  }: { hoursAgo?: number; payload?: object; status?: string } = {}
) {
  const jobs = JSON.parse(window.localStorage.getItem(at) ?? "[]");
  const job = {
    key,
    kind: "mark",
    ownerId: at.slice("bus.work.".length),
    payload,
    status,
    storedAt: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
  };
  window.localStorage.setItem(at, JSON.stringify([...jobs, job]));
}

const keysAt = (at: string) =>
  JSON.parse(window.localStorage.getItem(at) ?? "[]").map(
    (job: { key: string }) => job.key
  );

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

function setOnline(online: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  });
}

/** The app is open, and Me names this person. */
async function expectOpenAs(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Me" }));
  expect(await screen.findByText(name)).toBeInTheDocument();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(momentOn(TUESDAY, "04:08"));
  noteServerTime(new Date().toISOString());
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("a second sign-in on a shared phone", () => {
  it("opens as the person who just signed in, and ends the first one's session", async () => {
    comeBack();
    const { ended, spy } = serve();
    render(<BusApp />);

    await expectOpenAs("Second Person");
    expect(window.localStorage.getItem(SESSION)).toBe("s-second");
    expect(window.localStorage.getItem("bus.owner")).toBe(SECOND_ID);
    expect(ended).toEqual(["s-first"]);
    expect(countCalls(spy, REDEEM)).toBe(1);
    expect(countCalls(spy, REFRESH)).toBe(0);
  });

  it("records a mark made in that window under the person who just signed in", async () => {
    comeBack();
    const { marks } = serve();
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    fireEvent.click(screen.getByRole("button", { name: RE_START }));
    await waitFor(() => expect(marks).toHaveLength(1));
    expect(marks[0]?.as).toBe("Bearer access-second");
  });

  it("keeps the same person's waiting work when they sign in twice", async () => {
    comeBack();
    add(FIRST_WORK, "own");
    serve({
      onMark: down,
      redeem: () => json(200, loginBody({ ...FIRST, sessionToken: "s-again" })),
    });
    render(<BusApp />);

    await expectOpenAs("Test Person");
    expect(window.localStorage.getItem(SESSION)).toBe("s-again");
    expect(keysAt(FIRST_WORK)).toEqual(["own"]);
  });

  it.each([
    ["expired", () => json(400, { detail: "no" }), RE_NOT_FINISHED],
    ["without a connection", offline, RE_NO_CONNECTION],
  ])(
    "says so when the sign-in is refused, and who is still here: %s",
    async (_why, redeem, words) => {
      comeBack();
      add(FIRST_WORK, "kept", { status: "rejected" });
      const { ended } = serve({ redeem });
      render(<BusApp navigate={vi.fn()} />);

      expect(await screen.findByRole("alert")).toHaveTextContent(words);
      expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
      expect(window.localStorage.getItem(SESSION)).toBe("s-first-2");
      expect(ended).toEqual([]);
      expect(
        screen.getByText(
          "1 not accepted for Test Person. Signing Test Person out deletes it."
        )
      ).toBeInTheDocument();
      press("Sign Test Person out");
      await waitFor(() => expect(ended).toEqual(["s-first-2"]));
      await waitFor(() => expect(screen.queryByText(RE_STILL)).toBeNull());
      expect(keysAt(FIRST_WORK)).toEqual([]);
      expect(window.localStorage.getItem(SESSION)).toBeNull();
    }
  );

  it("says so when the sign-in site sends this window's attempt back refused", async () => {
    comeBack(`?error=access_denied&state=${STATE}`);
    const { spy } = serve();
    render(<BusApp />);

    expect(await screen.findByText(RE_NOT_FINISHED)).toBeInTheDocument();
    expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
    expect(countCalls(spy, REDEEM)).toBe(0);
  });

  it("cannot name the first person without a connection, and still says so", async () => {
    comeBack();
    serve({ onRefresh: offline, redeem: offline });
    render(<BusApp />);

    expect(await screen.findByText(RE_SOMEBODY)).toBeInTheDocument();
    expect(window.localStorage.getItem(SESSION)).toBe("s-first");
  });

  it("ignores an address this window did not start", async () => {
    comeBack("?code=one-use-code-0123456789&state=somebody-elses-0123456789");
    const { spy } = serve();
    render(<BusApp />);

    await expectOpenAs("Test Person");
    expect(countCalls(spy, REDEEM)).toBe(0);
    expect(window.location.search).toBe("");
  });

  it("says so when the window is reloaded before the sign-in is finished", async () => {
    comeBack();
    serve({ redeem: () => new Promise<Response>(() => undefined) });
    const view = render(<BusApp />);
    view.unmount();
    render(<BusApp />);

    expect(await screen.findByText(RE_NOT_FINISHED)).toBeInTheDocument();
    expect(await screen.findByText(RE_STILL)).toBeInTheDocument();
  });
});

describe("a second sign-in while the first person's work waits", () => {
  it("sends a mark and a check-in as the first person, then opens as the second", async () => {
    comeBack();
    add(FIRST_WORK, "mark");
    add(FIRST_WORK, "check-in", { payload: checkIn });
    const { checkIns, ended, marks, spy } = serve();
    render(<BusApp />);

    await expectOpenAs("Second Person");
    expect(marks.map(({ as, key }) => [as, key])).toEqual([
      ["Bearer access-first", "mark"],
    ]);
    expect(checkIns).toHaveLength(1);
    expect(countCalls(spy, MARKS)).toBe(1);
    expect(ended).toEqual(["s-first-2"]);
    expect(keysAt(FIRST_WORK)).toEqual([]);
  });

  it("asks when it cannot be sent, and deletes it only on 'go on'", async () => {
    comeBack();
    add(FIRST_WORK, "mark");
    add(FIRST_WORK, "check-in", { payload: checkIn });
    const { ended, spy } = serve({ onMark: down });
    render(<BusApp />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "2 waiting to send for Test Person. Signing in as Second Person deletes it."
    );
    expect(keysAt(FIRST_WORK)).toEqual(["mark", "check-in"]);
    expect(ended).toEqual([]);
    press(GO_ON);
    await expectOpenAs("Second Person");
    expect(keysAt(FIRST_WORK)).toEqual([]);
    expect(ended).toEqual(["s-first-2"]);
    expect(countCalls(spy, MARKS)).toBe(1);
  });

  it("keeps everything on 'stay', and ends the second person's session", async () => {
    comeBack();
    add(FIRST_WORK, "mark");
    const { ended } = serve({ onMark: down });
    const navigate = vi.fn();
    render(<BusApp navigate={navigate} />);

    fireEvent.click(await screen.findByRole("button", { name: STAY }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        "https://auth.example.test/signed-out?app=bus&device=1"
      )
    );
    expect(ended).toEqual(["s-second"]);
    expect(keysAt(FIRST_WORK)).toEqual(["mark"]);
    expect(window.localStorage.getItem(SESSION)).toBe("s-first-2");
    // The next sign-in cannot go on as the person who was turned away.
    expect(window.localStorage.getItem(FRESH)).toBe("1");
    press("Go on as Test Person");
    await expectOpenAs("Test Person");
  });

  it("leaves the first person signed in when the window closes while it asks", async () => {
    comeBack();
    add(FIRST_WORK, "mark");
    serve({ onMark: down });
    const view = render(<BusApp />);
    await screen.findByRole("alert");
    view.unmount();

    expect(window.localStorage.getItem(SESSION)).toBe("s-first-2");
    expect(window.localStorage.getItem("bus.owner")).toBe(FIRST_ID);
    const kept = JSON.stringify([
      { ...window.localStorage },
      { ...window.sessionStorage },
    ]);
    expect(kept).not.toContain("s-second");
    expect(kept).not.toContain("access-second");
    expect(window.localStorage.getItem(FRESH)).toBe("1");
  });

  it("asks about work of people whose session is over, and never wipes it unasked", async () => {
    startedHere();
    add(FIRST_WORK, "mark");
    add(THIRD_WORK, "refused", { status: "rejected" });
    add(SECOND_WORK, "own", { status: "rejected" });
    serve();
    render(<BusApp navigate={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "1 waiting to send, this phone cannot say for whom. 1 not accepted, this phone cannot say for whom. Signing in as Second Person deletes it."
    );
    press("Keep it, do not sign in as Second Person");
    expect(
      await screen.findByRole("button", { name: SIGN_IN })
    ).toBeInTheDocument();
    expect(keysAt(FIRST_WORK)).toEqual(["mark"]);
    expect(keysAt(THIRD_WORK)).toEqual(["refused"]);
    expect(window.localStorage.getItem(SESSION)).toBeNull();
  });

  it("keeps what comes in after the answer, and never shows or sends it to the second", async () => {
    comeBack();
    add(FIRST_WORK, "mark");
    const { spy, world } = serve({ onMark: down });
    world.onSignOut = () => add(FIRST_WORK, "late");
    render(<BusApp />);
    fireEvent.click(await screen.findByRole("button", { name: GO_ON }));

    await expectOpenAs("Second Person");
    world.onMark = () => null;
    window.dispatchEvent(new Event("online"));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await screen.findByRole("button", { name: "Open this run" });
    expect(document.body).not.toHaveTextContent(RE_WAITING);
    expect(countCalls(spy, MARKS)).toBe(1);
    expect(keysAt(FIRST_WORK)).toEqual(["late"]);
  });

  it("asks again when more came in than the question said", async () => {
    comeBack();
    add(FIRST_WORK, "mark");
    const { ended } = serve({ onMark: down });
    render(<BusApp />);
    await screen.findByRole("alert");
    add(FIRST_WORK, "later");
    press(GO_ON);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "2 waiting to send for Test Person."
    );
    expect(keysAt(FIRST_WORK)).toEqual(["mark", "later"]);
    expect(ended).toEqual([]);
  });

  it("asks after ten seconds when no answer comes, and sends nothing later", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    comeBack();
    add(FIRST_WORK, "mark");
    add(FIRST_WORK, "check-in", { payload: checkIn });
    let answer: (response: Response) => void = () => undefined;
    const { checkIns, spy } = serve({
      onMark: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    render(<BusApp />);
    await waitFor(() => expect(countCalls(spy, MARKS)).toBe(1));
    expect(screen.queryByRole("alert")).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "2 waiting to send for Test Person."
    );
    answer(json(409, { detail: "no" }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(checkIns).toEqual([]);
  });

  it("does not take the time of the sign-in for the time of the answer", async () => {
    comeBack();
    add(FIRST_WORK, "mark");
    serve({ onMark: down, runs: "down" });
    render(<BusApp />);
    await screen.findByRole("alert");
    // The question stays open for twenty minutes.
    vi.setSystemTime(momentOn(TUESDAY, "04:28"));
    press(GO_ON);
    await waitFor(() =>
      expect(window.localStorage.getItem(SESSION)).toBe("s-second")
    );
    expect(timeNow().toISOString()).toBe(
      momentOn(TUESDAY, "04:28").toISOString()
    );
  });
});

describe("the first person's own window, open meanwhile", () => {
  /** Opens it as the first person; the second one signs in elsewhere after. */
  async function open() {
    window.localStorage.setItem(SESSION, "s-first");
    window.localStorage.setItem("bus.owner", FIRST_ID);
    const server = serve();
    render(<BusApp navigate={vi.fn()} />);
    await expectOpenAs("Test Person");
    server.world.signedIn = SECOND;
    window.localStorage.setItem(SESSION, "s-second-0");
    window.localStorage.setItem("bus.owner", SECOND_ID);
    return server;
  }

  it("signs nobody out for the first person's button, and shows who is here", async () => {
    const { ended } = await open();
    add(FIRST_WORK, "mark", { status: "rejected" });
    add(SECOND_WORK, "own");
    press("Sign out");
    // The first press says what it would delete.
    await screen.findByText("1 mark not accepted. Signing out deletes it.");
    press("Sign out");
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign out and delete" })
    );

    expect(await screen.findByText(RE_SECOND_HERE)).toBeInTheDocument();
    expect(ended).toEqual([]);
    expect(window.localStorage.getItem(SESSION)).toBe("s-second");
    expect(keysAt(FIRST_WORK)).toEqual(["mark"]);
    expect(keysAt(SECOND_WORK)).toEqual(["own"]);
  });

  it("signs nobody out without an answer to who is here, and says so", async () => {
    const { ended, world } = await open();
    world.onRefresh = offline;
    press("Sign out");

    expect(await screen.findByText(RE_NOBODY_OUT)).toBeInTheDocument();
    expect(ended).toEqual([]);
    expect(window.localStorage.getItem(SESSION)).toBe("s-second-0");
  });
});

describe("work that waited too long", () => {
  const signedIn = () => {
    window.localStorage.setItem(SESSION, "s-first");
    window.localStorage.setItem("bus.owner", FIRST_ID);
  };

  it("says so in an app that stayed open, and again after a reload until it is read", async () => {
    signedIn();
    add(FIRST_WORK, "mark");
    serve({ onMark: down });
    const view = render(<BusApp />);
    await screen.findByText(RE_WAITING);
    setOnline(false);
    vi.setSystemTime(Date.now() + 13 * HOUR);
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByText(RE_NEVER_SENT)).toBeInTheDocument();
    expect(keysAt(FIRST_WORK)).toEqual([]);
    view.unmount();

    setOnline(true);
    const again = render(<BusApp />);
    // The screen of the loaded runs may take the place of the first one here.
    await waitFor(() =>
      expect(screen.getByText(RE_NEVER_SENT)).toBeInTheDocument()
    );
    press("I have read this");
    await waitFor(() => expect(screen.queryByText(RE_NEVER_SENT)).toBeNull());
    again.unmount();
    render(<BusApp />);
    await expectOpenAs("Test Person");
    press("Today");
    expect(screen.queryByText(RE_NEVER_SENT)).toBeNull();
  });

  it("tells only its owner, also after somebody else opened the app", async () => {
    startedHere();
    add(FIRST_WORK, "mark", {
      hoursAgo: 13,
      payload: { ...start, label: "Palm Row" },
    });
    serve();
    const view = render(<BusApp />);
    await expectOpenAs("Second Person");
    press("Today");
    expect(screen.queryByText(RE_NEVER_SENT)).toBeNull();
    view.unmount();

    signedIn();
    serve();
    render(<BusApp />);
    // As above: the screen of the loaded runs may take the place of the first one.
    await waitFor(() =>
      expect(screen.getByText(RE_NEVER_SENT)).toBeInTheDocument()
    );
    expect(screen.getAllByText(RE_PALM_ROW).length).toBeGreaterThan(0);
  });

  it("forgets it after seven days", async () => {
    startedHere();
    add(FIRST_WORK, "mark", { hoursAgo: 8 * 24 });
    serve();
    render(<BusApp />);
    await expectOpenAs("Second Person");
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(FIRST_ID);
  });
});

describe("a person whose part was taken away", () => {
  it("is asked before signing out deletes what still waits", async () => {
    window.localStorage.setItem(SESSION, "s-first");
    window.localStorage.setItem("bus.owner", FIRST_ID);
    add(FIRST_WORK, "refused", { status: "rejected" });
    const { ended } = serve({ board: "forbidden", runs: "forbidden" });
    render(<BusApp navigate={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "1 mark not accepted"
    );
    expect(ended).toEqual([]);
    press("Sign out and delete");
    await waitFor(() => expect(ended).toHaveLength(1));
    expect(keysAt(FIRST_WORK)).toEqual([]);
  });
});
