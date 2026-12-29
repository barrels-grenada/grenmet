// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BusApp } from "@/components/bus-app";
import { momentOn, noteServerTime } from "@/lib/clock";
import {
  at,
  board,
  cancelledBus,
  driverRuns,
  driving,
  liveBus,
  run,
  SECOND_RUN,
  SEEN_BUS,
  TUESDAY,
  timetable,
} from "@/test/bus-data";
import { countCalls, json } from "@/test/bus-fetch";
import { busServer } from "@/test/bus-server";

const env = vi.hoisted(() => ({
  API_URL: "https://api.example.test" as string | null,
  AUTH_URL: "https://auth.example.test",
  OFFLINE_SHELL: false,
  SITE_URL: "https://bus.barrels.gd",
}));
vi.mock("@/env", () => ({ env }));

const OWNER = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const STOP_KEY = `bus.kept.${OWNER}.stop`;

function setTime(time: string, day = TUESDAY) {
  vi.setSystemTime(momentOn(day, time));
}

function setOnline(online: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  });
}

function press(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}

/** The app takes a second press within 1.5 s for a double tap. */
function pressLater(name: string | RegExp) {
  pressClock += 5000;
  press(name);
}
let pressClock = 0;

beforeEach(() => {
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true })
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  setTime("04:08");
  noteServerTime(new Date().toISOString());
  pressClock = 0;
  vi.spyOn(performance, "now").mockImplementation(() => pressClock);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  window.localStorage.setItem("bus.session", "s".repeat(43));
  window.localStorage.setItem("bus.owner", OWNER);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function chooseStop() {
  window.localStorage.setItem(
    STOP_KEY,
    JSON.stringify({ savedAt: at("04:00"), value: { id: 4, name: "Palm Row" } })
  );
}

const RE_AT_THIS_STOP = /At this stop/u;
const RE_START = /Start this run/u;
const RE_NOT_FREE = /This does not mean you are free/u;
const RE_WAITING = /waiting to send/u;
const RE_CLOCK_WRONG = /clock is wrong/u;
const RE_LEAVES = /leaves Fern Valley at 4:10/u;
const RE_NOT_TODAY = /The 4:38\sam bus does not/u;
const RE_SAVED = /Saved on this phone yesterday at 6:10/u;
const RE_NOT_SEEN = /We cannot see the bus now/u;
const RE_STOPS_CHANGED = /stops of this run have changed/u;
const RE_UNDO = /^Undo/u;
const RE_TOO_LATE = /It was too late for that/u;
const RE_ENDED_ROW = /Ended at 5:22/u;
const RE_CANCELLED = /Cancelled, do not drive/u;
const RE_CANCELLED_AT = /Cancelled by Transport at 5:30/u;
const RE_ASK_HOME = /how you get home/u;
const RE_BROKEN_DOWN = /The bus has broken down/u;
const RE_SENT_LATE = /This was sent late/u;
const RE_CHECKED_IN = /Checked in at/u;
const RUNS_CALL = "GET /api/v1/transport/me/runs";
const RE_SECOND = /Second Person signed in on this phone/u;
const RE_FIRST_WAITS = /1 waiting to send for Test Person/u;
const RE_NAMELESS_WAITS = /1 waiting to send for the person before/u;
const RE_TWO_WAIT = /2 waiting to send for Test Person/u;
const RE_SECOND_WAITS = /1 waiting to send for Second Person/u;
const NEXT_CALL = "GET /api/v1/transport/me/stops/4/next-bus";

describe("a driver", () => {
  it("drives a run: start, each stop, and the next one is the big one", async () => {
    const server = busServer({
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    // The title takes the focus, so a screen reader says where it is.
    expect(document.activeElement?.tagName).toBe("H1");
    press(RE_START);
    expect(
      screen.getByRole("heading", { name: "Fern Valley" })
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1 })
    );
    setTime("04:11");
    pressLater(RE_AT_THIS_STOP);
    expect(
      screen.getByRole("heading", { name: "Old Mill Junction" })
    ).toBeInTheDocument();
    await waitFor(() => expect(server.marks).toHaveLength(2));
    expect(
      server.marks.map(({ body }) => [body.step, body.stopSequence])
    ).toEqual([
      ["start", null],
      ["stop", 1],
    ]);
  });

  it("takes a double tap for one stop", async () => {
    setTime("04:11");
    busServer({
      runs: () =>
        driverRuns([run({ startedAt: at("04:10"), status: "under_way" })]),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Go on with this run" })
    );
    press(RE_AT_THIS_STOP);
    press(RE_AT_THIS_STOP);
    expect(
      screen.getByRole("heading", { name: "Old Mill Junction" })
    ).toBeInTheDocument();
  });

  it("sends marks made without signal once, in order, with their own times", async () => {
    const server = busServer({
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    setOnline(false);
    setTime("04:10");
    pressLater(RE_START);
    setTime("04:11");
    pressLater(RE_AT_THIS_STOP);
    setTime("04:25");
    pressLater(RE_AT_THIS_STOP);
    expect(screen.getByText("3 marks are waiting to send")).toBeInTheDocument();
    expect(server.marks).toHaveLength(0);

    setTime("04:40");
    setOnline(true);
    await waitFor(() => expect(server.marks).toHaveLength(3));
    await waitFor(() => expect(screen.queryByText(RE_WAITING)).toBeNull());
    expect(server.marks.map(({ body }) => body.deviceTime)).toEqual([
      at("04:10"),
      at("04:11"),
      at("04:25"),
    ]);
    expect(new Set(server.marks.map(({ key }) => key)).size).toBe(3);
    // The driver keeps reading 4:25, though the server wrote 4:40.
    expect(screen.getByText("4:25 am")).toBeInTheDocument();
  });

  it("keeps the pressed start and end on another phone, and says when it was cancelled", async () => {
    setTime("05:45");
    busServer({
      runs: () =>
        driverRuns([
          driving(
            { 6: "05:21" },
            {
              endedAt: at("05:40"),
              endedPressedAt: at("05:22"),
              status: "ended",
            }
          ),
          {
            ...SECOND_RUN,
            cancelledAt: at("05:30"),
            cancelReason: "The bus has broken down.",
            status: "cancelled",
          },
        ]),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByRole("button", { name: RE_ENDED_ROW })
    ).toBeInTheDocument();
    press(RE_CANCELLED);
    expect(screen.getByText(RE_CANCELLED_AT)).toBeInTheDocument();
  });

  it("closes and opens with waiting marks, without and then with signal", async () => {
    const server = busServer({
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    const first = render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    setOnline(false);
    pressLater(RE_START);
    first.unmount();

    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Go on with this run" })
    );
    expect(screen.getByText("1 mark is waiting to send")).toBeInTheDocument();
    setOnline(true);
    await waitFor(() => expect(server.marks).toHaveLength(1));
    expect(server.marks[0]?.body.step).toBe("start");
  });

  it("shows a refused mark until it was read, and puts the run back", async () => {
    busServer({
      onMark: () => json(404, { detail: "Run not found" }),
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    press(RE_START);
    expect(await screen.findByText("1 mark not accepted")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RE_START })).toBeInTheDocument();
    press("I have read this");
    expect(screen.queryByText("1 mark not accepted")).toBeNull();
  });

  it("names the stop with its mark, and says what to do when the stops have changed", async () => {
    const seen: unknown[] = [];
    busServer({
      onMark: ({ body }) => {
        seen.push([body.stopSequence, body.stopId]);
        return json(409, { detail: "The stops of this run have changed" });
      },
      runs: () => driverRuns([driving({ 1: "04:11" }), SECOND_RUN]),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Go on with this run" })
    );
    press(RE_AT_THIS_STOP);
    expect(await screen.findByText(RE_STOPS_CHANGED)).toBeInTheDocument();
    expect(seen).toEqual([[2, 2]]);
  });

  it("never shows a failed load as a free day", async () => {
    window.localStorage.setItem(
      `bus.kept.${OWNER}.roles`,
      JSON.stringify({
        savedAt: at("04:00"),
        value: { drives: true, rides: false },
      })
    );
    busServer({ runs: "down", timetable: timetable() });
    render(<BusApp />);
    expect(
      await screen.findByText("Your runs could not be loaded")
    ).toBeInTheDocument();
    expect(screen.getByText(RE_NOT_FREE)).toBeInTheDocument();
    expect(screen.queryByText("No runs for you today")).toBeNull();
  });

  it("does not read yesterday's saved list as today's after midnight", async () => {
    const server = busServer({
      runs: () => driverRuns([]),
      timetable: timetable(),
    });
    const first = render(<BusApp />);
    expect(
      await screen.findByText("No runs for you today")
    ).toBeInTheDocument();
    first.unmount();
    server.world.runs = "down";
    setTime("00:10", "2027-01-13");
    render(<BusApp />);
    expect(
      await screen.findByText("Your runs could not be loaded")
    ).toBeInTheDocument();
    expect(screen.queryByText("No runs for you today")).toBeNull();
  });

  it("judges early by the real time when the phone's clock is wrong", async () => {
    // The phone says 7:35; the server says 4:35.
    setTime("07:35");
    busServer({
      runs: () =>
        driverRuns([
          {
            ...run({ startedAt: at("04:10"), status: "under_way" }),
            stops: run().stops.map((stop) =>
              stop.sequence < 4 ? { ...stop, reachedAt: at("04:30") } : stop
            ),
          },
        ]),
      serverTime: () => momentOn(TUESDAY, "04:35"),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(await screen.findByText(RE_CLOCK_WRONG)).toBeInTheDocument();
    press("Go on with this run");
    press(RE_AT_THIS_STOP);
    expect(
      screen.getByRole("heading", { name: "Wait until 4:38\u00A0am" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RE_AT_THIS_STOP })).toBeNull();
    press("Go on to Coral Bay now");
    expect(
      screen.getByRole("heading", { name: "Coral Bay" })
    ).toBeInTheDocument();
  });

  it("goes on to the next stop on a phone that refuses storage", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Refused", "QuotaExceededError");
    });
    const server = busServer({
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    pressLater(RE_START);
    await waitFor(() => expect(server.marks).toHaveLength(1));
    setTime("04:11");
    pressLater(RE_AT_THIS_STOP);
    await waitFor(() => expect(server.marks).toHaveLength(2));
    expect(
      await screen.findByRole("heading", { name: "Old Mill Junction" })
    ).toBeInTheDocument();
  });

  it("leaves from Me without another Back step", async () => {
    busServer({ runs: () => driverRuns(), timetable: timetable() });
    const go = vi
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);
    const navigate = vi.fn();
    render(<BusApp navigate={navigate} />);
    fireEvent.click(await screen.findByRole("button", { name: "Me" }));
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    press("Sign out");
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        "https://auth.example.test/signed-out?app=bus&device=1"
      )
    );
    await new Promise<void>((resolve) => setTimeout(resolve));
    expect(go).not.toHaveBeenCalled();
  });

  it("warns before signing out deletes waiting marks", async () => {
    busServer({ runs: () => driverRuns(), timetable: timetable() });
    const navigate = vi.fn();
    render(<BusApp navigate={navigate} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    setOnline(false);
    press(RE_START);
    press("Today");
    press("Me");
    expect(
      screen.getByText("1 mark is waiting to send. Signing out deletes it.")
    ).toBeInTheDocument();
    press("Sign out");
    const dialog = await screen.findByRole("dialog");
    expect(window.localStorage.getItem("bus.session")).not.toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Sign out and delete" })
    );
    expect(
      await screen.findByRole("heading", { name: "Sign in to Bus" })
    ).toBeInTheDocument();
    expect(
      Object.keys(window.localStorage).filter(
        (key) => key.startsWith("bus.work.") || key.startsWith("bus.kept.")
      )
    ).toEqual([]);
  });
});

describe("a corrected timetable", () => {
  it("keeps the open run on screen with its new stops", async () => {
    const server = busServer({
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    expect(screen.getByText("Fern Valley")).toBeInTheDocument();

    const corrected = run({
      stops: run().stops.map((stop) =>
        stop.sequence === 1 ? { ...stop, stopName: "Fern Valley, top" } : stop
      ),
      tripId: 901,
    });
    server.world.runs = () => driverRuns([corrected, SECOND_RUN]);
    setOnline(true);
    expect(await screen.findByText("Fern Valley, top")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RE_START })).toBeInTheDocument();
  });

  it("says so when Transport took the open run away", async () => {
    const server = busServer({
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    server.world.runs = () => driverRuns([SECOND_RUN]);
    setOnline(true);
    expect(
      await screen.findByText("This run is not yours any more")
    ).toBeInTheDocument();
  });
});

describe("a driver's mistake", () => {
  const open = async () =>
    fireEvent.click(
      await screen.findByRole("button", { name: "Go on with this run" })
    );
  const underWay = (over: Parameters<typeof driving>[1] = {}) =>
    driving({ 1: "04:11" }, over);

  it("takes the last stop back and marks it again", async () => {
    setTime("04:23");
    const server = busServer({
      runs: () => driverRuns([underWay()]),
      timetable: timetable(),
    });
    render(<BusApp />);
    await open();
    pressLater(RE_AT_THIS_STOP);
    await waitFor(() => expect(server.marks).toHaveLength(1));
    pressLater("Undo Old Mill Junction");
    expect(
      screen.getByRole("heading", { name: "Old Mill Junction" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RE_UNDO })).toBeNull();
    pressLater(RE_AT_THIS_STOP);
    await waitFor(() => expect(server.marks).toHaveLength(3));
    expect(
      server.marks.map(({ body }) => [body.step, body.stopSequence])
    ).toEqual([
      ["stop", 2],
      ["undo", 2],
      ["stop", 2],
    ]);
  });

  it("takes a stop back without signal, and says when that came too late", async () => {
    setTime("04:23");
    busServer({
      onMark: ({ body }) =>
        body.step === "undo" ? json(409, { detail: "Too late" }) : null,
      runs: () => driverRuns([underWay()]),
      timetable: timetable(),
    });
    render(<BusApp />);
    await open();
    setOnline(false);
    pressLater(RE_AT_THIS_STOP);
    pressLater("Undo Old Mill Junction");
    expect(
      screen.getByRole("heading", { name: "Old Mill Junction" })
    ).toBeInTheDocument();
    setOnline(true);
    expect(await screen.findByText(RE_TOO_LATE)).toBeInTheDocument();
    // The server still has the stop, so the run goes on from there.
    expect(
      screen.getByRole("heading", { name: "Saltbox Bridge" })
    ).toBeInTheDocument();
  });

  it("names the mark it takes back, also one that was not sent yet", async () => {
    setTime("04:23");
    const server = busServer({
      runs: () => driverRuns([underWay()]),
      timetable: timetable(),
    });
    render(<BusApp />);
    await open();
    setOnline(false);
    pressLater(RE_AT_THIS_STOP);
    pressLater("Undo Old Mill Junction");
    pressLater(RE_AT_THIS_STOP);
    setOnline(true);
    await waitFor(() => expect(server.marks).toHaveLength(3));
    // This one is taken back by the name the server gives.
    pressLater("Undo Old Mill Junction");
    await waitFor(() => expect(server.marks).toHaveLength(4));
    const [first, undo, second, secondUndo] = server.marks;
    expect(first?.body.correctsKey ?? null).toBeNull();
    expect(undo?.body.correctsKey).toBe(first?.key);
    expect(second?.key).not.toBe(first?.key);
    expect(secondUndo?.body.correctsKey).toBe(second?.key);
  });

  it("offers no undo after the server's time for it", async () => {
    setTime("04:20");
    busServer({
      runs: () =>
        driverRuns([
          underWay({ undoStopSequence: 1, undoStopUntil: at("04:16") }),
        ]),
      timetable: timetable(),
    });
    render(<BusApp />);
    await open();
    expect(screen.queryByRole("button", { name: RE_UNDO })).toBeNull();
  });

  it("opens a run again that was ended too early", async () => {
    setTime("04:23");
    const server = busServer({
      runs: () => driverRuns([underWay()]),
      timetable: timetable(),
    });
    render(<BusApp />);
    await open();
    press("The bus cannot go on");
    const dialog = await screen.findByRole("dialog");
    pressClock += 5000;
    fireEvent.click(
      within(dialog).getByRole("button", { name: "End the run here" })
    );
    expect(
      await screen.findByRole("heading", { name: "Run ended at 4:23\u00A0am" })
    ).toBeInTheDocument();
    pressLater("Open the run again");
    expect(
      screen.getByRole("heading", { name: "Old Mill Junction" })
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(server.marks.map(({ body }) => body.step)).toEqual([
        "end",
        "reopen",
      ])
    );
    const [end, reopen] = server.marks;
    expect(reopen?.body.correctsKey).toBe(end?.key);
  });

  it("records a press in a sheet right after a stop, and a double tap once", async () => {
    setTime("04:23");
    const server = busServer({
      runs: () => driverRuns([underWay()]),
      timetable: timetable(),
    });
    render(<BusApp />);
    await open();
    pressLater(RE_AT_THIS_STOP);
    // A second tap on the same button is still no second stop.
    pressClock += 300;
    press(RE_AT_THIS_STOP);
    press("The bus cannot go on");
    const dialog = await screen.findByRole("dialog");
    pressClock += 700;
    const end = within(dialog).getByRole("button", {
      name: "End the run here",
    });
    fireEvent.click(end);
    fireEvent.click(end);
    expect(
      await screen.findByRole("heading", { name: "Run ended at 4:23\u00A0am" })
    ).toBeInTheDocument();
    // The second tap may land on what the sheet had covered.
    press("Open the run again");
    await waitFor(() =>
      expect(server.marks.map(({ body }) => body.step)).toEqual(["stop", "end"])
    );
  });

  it("keeps an ended run on screen when it leaves the list", async () => {
    setTime("05:30");
    const ended = driving(
      { 6: "05:21" },
      { endedAt: at("05:22"), reopenUntil: at("05:27"), status: "ended" }
    );
    const server = busServer({
      runs: () => driverRuns([ended]),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(await screen.findByRole("button", { name: RE_ENDED_ROW }));
    server.world.runs = () => driverRuns([]);
    const before = countCalls(server.spy, RUNS_CALL);
    setOnline(true);
    await waitFor(() =>
      expect(countCalls(server.spy, RUNS_CALL)).toBeGreaterThan(before)
    );
    await waitFor(() =>
      expect(
        window.localStorage.getItem(`bus.kept.${OWNER}.runs`)
      ).not.toContain("North coast")
    );
    expect(
      screen.getByRole("heading", { name: "Run ended at 5:22\u00A0am" })
    ).toBeInTheDocument();
  });
});

describe("two people in two windows of one phone", () => {
  const SECOND_ID = "1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9";
  const FIRST_WORK = `bus.work.${OWNER}`;
  const SECOND_WORK = `bus.work.${SECOND_ID}`;
  const LOGOUT = "POST /api/v1/auth/sessions/logout";
  const GO_ON = "Go on as Second Person";
  const SIGN_OUT = "Sign Second Person out";

  /** The first person marks a start without signal; then the second signs in elsewhere. */
  async function replaced({ reopened = false } = {}) {
    const server = busServer({
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    const navigate = vi.fn();
    render(<BusApp navigate={navigate} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open this run" })
    );
    setOnline(false);
    press(RE_START);
    const work = window.localStorage.getItem(FIRST_WORK) ?? "";
    expect(work).not.toBe("");
    if (reopened) {
      cleanup();
      render(<BusApp navigate={navigate} />);
      await screen.findByRole("button", { name: "Me" });
    }
    server.world.signedIn = { fullName: "Second Person", userId: SECOND_ID };
    window.localStorage.setItem("bus.session", "t".repeat(43));
    window.localStorage.setItem("bus.owner", SECOND_ID);
    // The first person's access token ends, so the next call renews it.
    setTime("04:40");
    setOnline(true);
    expect(await screen.findByText(RE_SECOND)).toBeInTheDocument();
    return { navigate, server, work };
  }

  /** What another window stores; a browser tells this one, unless it is asleep. */
  function storeForSecond(work: string, keys: readonly string[]) {
    const [job] = JSON.parse(work);
    window.localStorage.setItem(
      SECOND_WORK,
      JSON.stringify(keys.map((key) => ({ ...job, key, ownerId: SECOND_ID })))
    );
  }

  it("asks, and sends nothing of the first person as the second", async () => {
    const { server, work } = await replaced();
    expect(screen.getByText(RE_FIRST_WAITS)).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(server.marks).toEqual([]);
    expect(window.localStorage.getItem(FIRST_WORK)).toBe(work);
    press(GO_ON);
    fireEvent.click(await screen.findByRole("button", { name: "Me" }));
    expect(await screen.findByText("Second Person")).toBeInTheDocument();
    expect(window.localStorage.getItem(FIRST_WORK)).toBeNull();
    expect(server.marks).toEqual([]);
  });

  it("asks also when the app was opened again without signal", async () => {
    const { server } = await replaced({ reopened: true });
    expect(screen.getByText(RE_NAMELESS_WAITS)).toBeInTheDocument();
    expect(server.marks).toEqual([]);
  });

  it("keeps the first person's work when the second is signed out", async () => {
    const { navigate, server, work } = await replaced();
    press(SIGN_OUT);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(countCalls(server.spy, LOGOUT)).toBe(1);
    expect(window.localStorage.getItem(FIRST_WORK)).toBe(work);
    expect(window.localStorage.getItem("bus.session")).toBeNull();
  });

  it("asks again when the second person's work came in after it had asked", async () => {
    const { navigate, server, work } = await replaced();
    storeForSecond(work, ["later"]);
    press(SIGN_OUT);
    expect(await screen.findByText(RE_SECOND_WAITS)).toBeInTheDocument();
    expect(countCalls(server.spy, LOGOUT)).toBe(0);
    expect(window.localStorage.getItem(SECOND_WORK)).toContain("later");
    press(SIGN_OUT);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(window.localStorage.getItem(SECOND_WORK)).toBeNull();
    expect(window.localStorage.getItem(FIRST_WORK)).toBe(work);
  });

  it("asks again before going on deletes more than it said", async () => {
    const { work } = await replaced();
    const [job] = JSON.parse(work);
    const more = JSON.stringify([job, { ...job, key: "later" }]);
    window.localStorage.setItem(FIRST_WORK, more);
    press(GO_ON);
    expect(await screen.findByText(RE_TWO_WAIT)).toBeInTheDocument();
    expect(window.localStorage.getItem(FIRST_WORK)).toBe(more);
  });

  it("shows new work as soon as the browser tells of it", async () => {
    const { work } = await replaced();
    storeForSecond(work, ["later"]);
    // The screen is up a moment before it listens, so the browser tells it until then.
    await waitFor(() => {
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key: SECOND_WORK }));
      });
      expect(screen.getByText(RE_SECOND_WAITS)).toBeInTheDocument();
    });
  });
});

describe("a run Transport has cancelled", () => {
  it("is not the next run, and opens on the reason", async () => {
    const cancelled = run({
      cancelReason: "The bus has broken down.",
      status: "cancelled",
    });
    busServer({
      runs: () => driverRuns([cancelled, SECOND_RUN]),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(await screen.findByRole("button", { name: RE_CANCELLED }));
    expect(
      screen.getByRole("heading", { name: "Do not drive the 4:10\u00A0am run" })
    ).toBeInTheDocument();
    expect(screen.getByText(RE_BROKEN_DOWN)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RE_START })).toBeNull();
  });
});

describe("who sees what", () => {
  it("gives a person with both roles both parts", async () => {
    busServer({
      board: () => board(),
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByRole("button", { name: "Next bus" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    press("Next bus");
    expect(
      await screen.findByRole("heading", { name: "Where do you get on?" })
    ).toBeInTheDocument();
  });

  it("tells a person with neither what to do", async () => {
    busServer({ timetable: timetable() });
    render(<BusApp />);
    expect(
      await screen.findByRole("heading", {
        name: "You are not on the staff bus list yet",
      })
    ).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("takes the driver's part away when the role is gone", async () => {
    const server = busServer({
      board: () => board(),
      runs: () => driverRuns(),
      timetable: timetable(),
    });
    chooseStop();
    render(<BusApp />);
    await screen.findByRole("button", { name: "Open this run" });
    await screen.findByRole("button", { name: "Next bus" });
    server.world.runs = "forbidden";
    setOnline(true);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Today" })).toBeNull()
    );
    expect(
      await screen.findByRole("heading", { name: "Palm Row" })
    ).toBeInTheDocument();
  });
});

describe("a rider", () => {
  it("chooses a stop once and reads a planned time as planned", async () => {
    setTime("04:05");
    busServer({ board: () => board(), timetable: timetable() });
    render(<BusApp />);
    fireEvent.change(await screen.findByLabelText("Find your stop"), {
      target: { value: "palm" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Palm Row" }));
    press("Use Palm Row");
    expect(await screen.findByText("By the timetable")).toBeInTheDocument();
    // The first stop is named a moment after the title.
    expect(await screen.findByText(RE_LEAVES)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "I am on the bus" })
    ).toBeNull();
    expect(window.localStorage.getItem(STOP_KEY)).toContain("Palm Row");
  });

  it("does not offer the saved stop once no bus to work calls there", async () => {
    setTime("04:05");
    const plan = timetable();
    const trips = plan.detail.trips.map((trip) => ({
      ...trip,
      stops: trip.stops.filter((stop) => stop.stopId !== 4),
    }));
    busServer({
      board: () => board(),
      timetable: { ...plan, detail: { ...plan.detail, trips } },
    });
    chooseStop();
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change my stop" })
    );
    expect(await screen.findByLabelText("Find your stop")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use Palm Row" })).toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Coral Bay" }));
    expect(
      screen.getByRole("button", { name: "Use Coral Bay" })
    ).toBeInTheDocument();
  });

  it("still offers the saved stop while another is searched", async () => {
    setTime("04:05");
    busServer({ board: () => board(), timetable: timetable() });
    chooseStop();
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Change my stop" })
    );
    fireEvent.change(await screen.findByLabelText("Find your stop"), {
      target: { value: "coral" },
    });
    expect(
      screen.getByRole("button", { name: "Use Palm Row" })
    ).toBeInTheDocument();
  });

  it("states what a driver marked and checks in", async () => {
    setTime("04:27");
    chooseStop();
    const server = busServer({
      board: () => board({ buses: [SEEN_BUS], checkedAt: at("04:27") }),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByText("Passed Old Mill Junction at 4:25 am")
    ).toBeInTheDocument();
    expect(screen.queryByText("By the timetable")).toBeNull();
    press("I am on the bus");
    expect(
      await screen.findByText("Checked in at 4:27 am")
    ).toBeInTheDocument();
    expect(server.checkIns).toEqual([
      {
        pressedAt: at("04:27"),
        serviceDate: TUESDAY,
        stopId: 4,
        tripId: 101,
      },
    ]);
    press("I am not on this bus");
    expect(
      await screen.findByRole("button", { name: "I am on the bus" })
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(server.checkInUndos).toEqual([
        { pressedAt: at("04:27"), serviceDate: TUESDAY, tripId: 101 },
      ])
    );
  });

  it("still checks in to the bus that has just called at the stop", async () => {
    setTime("04:41");
    chooseStop();
    const server = busServer({
      board: () =>
        board({
          buses: [
            liveBus({
              departsAt: at("04:47"),
              scheduledAt: at("05:15"),
              tripId: 103,
            }),
          ],
          checkedAt: at("04:41"),
          justCalled: [
            liveBus({
              lastStopName: "Palm Row",
              lastStopReachedAt: at("04:39"),
              stopsBefore: 0,
              underWay: true,
            }),
          ],
        }),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByText("Route 2 was at Palm Row at 4:39 am")
    ).toBeInTheDocument();
    press("I am on this bus");
    expect(
      await screen.findByText("Checked in at 4:41 am")
    ).toBeInTheDocument();
    expect(server.checkIns).toEqual([
      {
        pressedAt: at("04:41"),
        serviceDate: TUESDAY,
        stopId: 4,
        tripId: 101,
      },
    ]);
  });

  it("tells a rider on the bus that it is cancelled, also after the page turned home", async () => {
    setTime("04:27");
    chooseStop();
    const server = busServer({
      board: () => board({ buses: [SEEN_BUS], checkedAt: at("04:27") }),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "I am on the bus" })
    );
    await screen.findByText("Checked in at 4:27 am");
    setTime("04:30");
    server.world.board = (direction) =>
      board({
        buses: [],
        cancelled: direction === "inbound" ? [cancelledBus()] : [],
        checkedAt: at("04:30"),
      });
    setOnline(true);
    expect(
      await screen.findByText("Transport has cancelled this bus")
    ).toBeInTheDocument();
    expect(screen.getByText(RE_BROKEN_DOWN)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Call Transport" })
    ).toBeInTheDocument();
  });

  it("keeps a check-in once the time to take it back is over", async () => {
    setTime("04:27");
    chooseStop();
    busServer({
      board: () => board({ buses: [SEEN_BUS], checkedAt: at("04:27") }),
      timetable: timetable(),
    });
    const first = render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "I am on the bus" })
    );
    await screen.findByText("Checked in at 4:27 am");
    await screen.findByRole("button", { name: "I am not on this bus" });
    first.unmount();
    setTime("04:33");
    render(<BusApp />);
    expect(
      await screen.findByText("Checked in at 4:27 am")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "I am not on this bus" })
    ).toBeNull();
  });

  it("never calls a refused check-in checked in, also after it was read", async () => {
    setTime("04:27");
    chooseStop();
    busServer({
      board: () => board({ buses: [SEEN_BUS], checkedAt: at("04:27") }),
      onCheckIn: () => json(409, { detail: "This bus is cancelled" }),
      timetable: timetable(),
    });
    const first = render(<BusApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "I am on the bus" })
    );
    expect(
      await screen.findByText("1 check-in not accepted")
    ).toBeInTheDocument();
    press("I have read this");
    expect(screen.queryByText(RE_CHECKED_IN)).toBeNull();
    first.unmount();
    render(<BusApp />);
    expect(
      await screen.findByRole("button", { name: "I am on the bus" })
    ).toBeInTheDocument();
    expect(screen.queryByText(RE_CHECKED_IN)).toBeNull();
  });

  it("stays signed in on Me, which asks only what the Bus sign-in may read", async () => {
    chooseStop();
    const server = busServer({ board: () => board(), timetable: timetable() });
    render(<BusApp />);
    await screen.findByRole("heading", { name: "Palm Row" });
    press("Me");
    expect(
      await screen.findByRole("heading", { name: "Weather warnings" })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", {
        name: "Try again: Weather warnings",
      })
    ).toBeInTheDocument();
    expect(countCalls(server.spy, "GET /api/v1/notifications")).toBe(0);
    expect(window.localStorage.getItem("bus.session")).not.toBeNull();
  });

  it("keeps a cancellation when the app is opened again without signal", async () => {
    setTime("04:20");
    chooseStop();
    busServer({
      board: () =>
        board({
          buses: [
            liveBus({
              departsAt: at("04:47"),
              scheduledAt: at("05:15"),
              tripId: 103,
            }),
          ],
          cancelled: [cancelledBus()],
          checkedAt: at("04:20"),
        }),
      timetable: timetable(),
    });
    const first = render(<BusApp />);
    await screen.findByText("The 4:38 am bus is cancelled");
    await waitFor(() =>
      expect(
        window.localStorage.getItem(`bus.kept.${OWNER}.timetable`)
      ).not.toBeNull()
    );
    first.unmount();
    setTime("04:30");
    setOnline(false);
    render(<BusApp />);
    expect(
      await screen.findByText("The 4:38 am bus is cancelled")
    ).toBeInTheDocument();
  });

  it("says that no bus comes tomorrow when the server says so", async () => {
    setTime("22:45");
    chooseStop();
    busServer({
      board: () => board({ buses: [], checkedAt: at("22:45") }),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByText("There is no bus here tomorrow either.")
    ).toBeInTheDocument();
  });

  it("asks for the way on screen only", async () => {
    setTime("14:00");
    chooseStop();
    const server = busServer({
      board: () => board({ buses: [], checkedAt: at("14:00") }),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Home" }));
    await waitFor(() => expect(countCalls(server.spy, NEXT_CALL)).toBe(2));
    const asked = server.spy.mock.calls
      .map(([request]) => new URL(request.url).searchParams.get("direction"))
      .filter((direction) => direction !== null);
    expect(asked).toEqual(["inbound", "outbound"]);
  });

  it("says that a bus is cancelled and why, above the next one", async () => {
    setTime("04:20");
    chooseStop();
    busServer({
      board: () =>
        board({
          buses: [
            liveBus({
              departsAt: at("04:47"),
              scheduledAt: at("05:15"),
              tripId: 103,
            }),
          ],
          cancelled: [cancelledBus()],
          checkedAt: at("04:20"),
        }),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByText("The 4:38 am bus is cancelled")
    ).toBeInTheDocument();
    expect(screen.getByText(RE_BROKEN_DOWN)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Call Transport" })
    ).toBeInTheDocument();
  });

  it("says when the cancelled bus home would have left, and whom to ask", async () => {
    setTime("22:00");
    chooseStop();
    busServer({
      board: () =>
        board({
          buses: [],
          cancelled: [
            cancelledBus({
              departsAt: at("22:20"),
              direction: "outbound",
              scheduledAt: at("23:02"),
              tripId: 108,
            }),
          ],
          checkedAt: at("22:00"),
        }),
      timetable: timetable(),
    });
    render(<BusApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Home" }));
    expect(
      await screen.findByText("The 10:20 pm bus is cancelled")
    ).toBeInTheDocument();
    expect(await screen.findByText(RE_ASK_HOME)).toBeInTheDocument();
  });

  it("says that a stop was sent late", async () => {
    setTime("04:35");
    chooseStop();
    busServer({
      board: () =>
        board({
          buses: [{ ...SEEN_BUS, lastStopReportedLate: true }],
          checkedAt: at("04:35"),
        }),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(await screen.findByText(RE_SENT_LATE)).toBeInTheDocument();
  });

  it("opens a new phone on the stop the account has", async () => {
    busServer({
      board: () => board(),
      savedStop: { direction: "inbound", stopId: 4, stopName: "Palm Row" },
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByRole("heading", { name: "Palm Row" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Where do you get on?" })
    ).toBeNull();
  });

  it("sends a stop chosen without signal when the signal is back", async () => {
    chooseStop();
    const server = busServer({ board: () => board(), timetable: timetable() });
    window.localStorage.setItem(
      `bus.kept.${OWNER}.roles`,
      JSON.stringify({
        savedAt: at("04:00"),
        value: { drives: false, rides: true },
      })
    );
    setOnline(false);
    render(<BusApp />);
    await screen.findByRole("heading", { name: "Palm Row" });
    expect(server.world.savedStop.stopId).toBeNull();
    setOnline(true);
    await waitFor(() =>
      expect(server.world.savedStop).toMatchObject({
        direction: "inbound",
        stopId: 4,
      })
    );
    await waitFor(() =>
      expect(window.localStorage.getItem(STOP_KEY)).toContain('"saved":true')
    );
  });

  it("asks for a stop again when the account refuses the one chosen without signal", async () => {
    chooseStop();
    busServer({
      board: () => board(),
      onSaveStop: () => json(404, { detail: "No bus calls at that stop" }),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByRole("heading", { name: "Where do you get on?" })
    ).toBeInTheDocument();
  });

  it("warns about a bus that has not started", async () => {
    setTime("04:21");
    chooseStop();
    busServer({
      board: () =>
        board({
          buses: [liveBus({ minutesLateToStart: 11 })],
          checkedAt: at("04:21"),
        }),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(
      await screen.findByText("Has not started, 11 minutes late")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Call Transport" })
    ).toHaveAttribute("href", "tel:+14735550100");
  });

  it("says it is a holiday and which bus does not run", async () => {
    setTime("04:20");
    chooseStop();
    busServer({
      board: () =>
        board({
          buses: [
            liveBus({
              departsAt: at("05:17"),
              scheduledAt: at("05:45"),
              tripId: 105,
            }),
          ],
          checkedAt: at("04:20"),
          publicHoliday: true,
        }),
      timetable: timetable(),
    });
    render(<BusApp />);
    expect(await screen.findByText("Public holiday today")).toBeInTheDocument();
    expect(await screen.findByText(RE_NOT_TODAY)).toBeInTheDocument();
  });

  it("opens without signal on the saved timetable and says its age", async () => {
    setTime("18:10", "2027-01-11");
    chooseStop();
    busServer({
      board: () => board({ buses: [], checkedAt: at("18:10", "2027-01-11") }),
      timetable: timetable(),
    });
    const first = render(<BusApp />);
    await waitFor(() =>
      expect(
        window.localStorage.getItem(`bus.kept.${OWNER}.timetable`)
      ).not.toBeNull()
    );
    await screen.findByRole("heading", { name: "Palm Row" });
    first.unmount();

    setTime("04:35");
    setOnline(false);
    render(<BusApp />);
    expect(await screen.findByText(RE_SAVED)).toBeInTheDocument();
    expect(await screen.findByText(RE_NOT_SEEN)).toBeInTheDocument();
    press("I am on the bus");
    expect(
      await screen.findByText("Saved at 4:35 am, waiting to send")
    ).toBeInTheDocument();
  });
});
