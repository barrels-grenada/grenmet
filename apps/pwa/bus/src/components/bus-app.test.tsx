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
  driverRuns,
  liveBus,
  run,
  SEEN_BUS,
  TUESDAY,
  timetable,
} from "@/test/bus-data";
import { json } from "@/test/bus-fetch";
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
    expect(screen.getByText(RE_LEAVES)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "I am on the bus" })
    ).toBeNull();
    expect(window.localStorage.getItem(STOP_KEY)).toContain("Palm Row");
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
      { serviceDate: TUESDAY, stopId: 4, tripId: 101 },
    ]);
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
    expect(screen.getByText(RE_NOT_SEEN)).toBeInTheDocument();
    press("I am on the bus");
    expect(
      await screen.findByText("Saved at 4:35 am, waiting to send")
    ).toBeInTheDocument();
  });
});
