// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CleanerWork } from "@/components/cleaner-work";
import { keepLabelFromPath } from "@/lib/pending-label";
import { reportError } from "@/lib/report-error";
import { JanitorSession, parseLogin } from "@/lib/session";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

// The camera needs a phone; the test stands in with a button that "reads" a label.
vi.mock("@barrelsgd/pwa-kit/components/barcode-camera", () => ({
  BarcodeCamera: (props: {
    onRead: (value: string) => void;
    screen?: { leading: ReactNode; title: ReactNode };
  }) => (
    <>
      {props.screen?.leading}
      {props.screen?.title}
      <button
        onClick={() => props.onRead("https://janitor.example.test/a/v1.x1.sig")}
        type="button"
      >
        Read the label
      </button>
    </>
  ),
}));

const SHIFTS = "GET /api/v1/janitorial/me/shift-assignments";
const VISITS = "GET /api/v1/janitorial/me/visits";
const START = "POST /api/v1/janitorial/me/visits";
const PROBLEMS = "POST /api/v1/janitorial/me/problems";
const PROBLEM_LIST = "GET /api/v1/janitorial/me/problems";
const COMPLETE = "POST /api/v1/janitorial/me/visits/";
const VISIT_ID = "11111111-2222-4333-8444-555555555555";
const CLOCK = "POST /api/v1/janitorial/me/shift-assignments/";
const SHIFT_ID = "99999999-2222-4333-8444-555555555555";

// Noon in Grenada on the fixtures' work date, so the tests do not depend on the real date.
const NOW = () => new Date("2026-12-10T16:00:00Z");

const RE_MORNING = /^Morning/u;
const RE_IN_AREA = /You are in Washroom 1/u;
const RE_EARLIER = /Still open from earlier/u;
const RE_NO_SHIFT = /No shift today/u;
const RE_NOT_ON_SHIFT = /not on your shift now/u;
const RE_NOT_RECOGNISED = /label was not recognised/u;
const RE_TRY_AGAIN = /Try again/u;
const RE_CLOCKED_IN = /You are clocked in/u;
const RE_ALREADY = /already clocked in/u;
const RE_WINDOW = /15 minutes before your shift/u;
const RE_OFFLINE = /No connection/u;
const RE_CANNOT_USE = /cannot use Janitor/u;
const RE_PHONE_CLOCK = /date and time/u;
const RE_REFRESH = /Refresh and check your shift/u;
const RE_WRONG = /Something went wrong/u;
const RE_ENDED = /session has ended/u;
const RE_EMAIL = /email/u;

const shift = {
  id: SHIFT_ID,
  workDate: "2026-12-10",
  shiftName: "Morning",
  startsAt: "06:00",
  endsAt: "14:00",
  zoneId: 1,
  zoneName: "Terminal",
  note: null,
  areas: [
    { id: 7, code: "a7", name: "Washroom 1", buildingId: 1 },
    { id: 8, code: "a8", name: "Lobby", buildingId: 1 },
  ],
};

function visit(completedAt: string | null) {
  return {
    id: VISIT_ID,
    areaId: 7,
    areaCode: "a7",
    areaName: "Washroom 1",
    shiftAssignmentId: SHIFT_ID,
    startedAt: "2026-12-10T10:00:00Z",
    completedAt,
  };
}

function session(): JanitorSession {
  const next = new JanitorSession({ origin: ORIGIN, storage: null });
  next.adopt(parseLogin(loginBody({})));
  return next;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("an answer that comes after the person has gone on", () => {
  /** An answer the test gives when it wants to. */
  function later() {
    let give: (response: Response) => void = () => undefined;
    const answer = new Promise<Response>((resolve) => {
      give = resolve;
    });
    return { answer, give: (response: Response) => give(response) };
  }

  it("does not open the area again once the camera was left", async () => {
    const start = later();
    let visits: unknown[] = [];
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, visits),
      [START]: () => start.answer,
    });
    render(<CleanerWork now={NOW} session={session()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Scan the label" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Read the label" }));
    await waitFor(() => expect(countCalls(spy, START)).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    visits = [visit(null)];
    start.give(json(201, visit(null)));
    // The visit is there to open, and the screen is still Today.
    expect(
      await screen.findByRole("button", { name: RE_IN_AREA })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Done here" })).toBeNull();
  });

  it("does not open an area on another tab", async () => {
    const start = later();
    const active = session();
    keepLabelFromPath("/a/v1.x1.sig");
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [START]: () => start.answer,
      [PROBLEM_LIST]: () => json(200, []),
    });
    const view = render(<CleanerWork now={NOW} session={active} />);
    await waitFor(() => expect(countCalls(spy, START)).toBe(1));
    view.rerender(<CleanerWork now={NOW} session={active} tab="reports" />);
    await screen.findByRole("heading", { name: "My reports" });
    const asked = countCalls(spy, VISITS);
    start.give(json(201, visit(null)));
    await waitFor(() => expect(countCalls(spy, VISITS)).toBeGreaterThan(asked));
    expect(
      screen.getByRole("heading", { name: "My reports" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Done here" })).toBeNull();
  });

  it("keeps a report being written when the visit is saved as done", async () => {
    const done = later();
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, [visit(null)]),
      [`${COMPLETE}${VISIT_ID}/complete`]: () => done.answer,
    });
    const view = render(<CleanerWork now={NOW} session={session()} />);
    fireEvent.click(await screen.findByRole("button", { name: RE_IN_AREA }));
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Something is wrong here" })
    );
    done.give(json(500, { detail: "x" }));
    await act(async () => {
      await done.answer;
    });
    expect(
      screen.getByRole("radio", { name: "Spill or mess" })
    ).toBeInTheDocument();
    view.unmount();
  });
});

describe("Today tab", () => {
  it("says there is no shift, without sample data", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, []),
      [VISITS]: () => json(200, []),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    expect(await screen.findByText(RE_NO_SHIFT)).toBeInTheDocument();
  });

  it("lists the shift with its areas, done and not yet", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, [visit("2026-12-10T10:20:00Z")]),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    expect(await screen.findByText(RE_MORNING)).toBeInTheDocument();
    expect(
      screen.getByText("Morning until 2:00 pm, Terminal")
    ).toBeInTheDocument();
    expect(screen.getByText("Washroom 1")).toBeInTheDocument();
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Go here next").parentElement).toHaveTextContent(
      "Lobby"
    );
  });

  it("shows Try again when the list fails, and loads on retry", async () => {
    let fail = true;
    routeFetch({
      [SHIFTS]: () => (fail ? json(500, { detail: "x" }) : json(200, [])),
      [VISITS]: () => json(200, []),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    fireEvent.click(await screen.findByRole("button", { name: RE_TRY_AGAIN }));
    fail = false;
    expect(await screen.findByText(RE_NO_SHIFT)).toBeInTheDocument();
  });

  it("refuses an answer that does not match the schema", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [{ id: "not-a-uuid" }]),
      [VISITS]: () => json(200, []),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    expect(
      await screen.findByRole("button", { name: RE_TRY_AGAIN })
    ).toBeInTheDocument();
    expect(screen.queryByText(RE_MORNING)).toBeNull();
  });

  it("records a visit from a scanned label and marks it done once", async () => {
    let started = false;
    let completed = false;
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () =>
        json(
          200,
          started ? [visit(completed ? "2026-12-10T10:20:00Z" : null)] : []
        ),
      [START]: async (request) => {
        expect(await request.json()).toEqual({
          qrToken: "v1.x1.sig",
          idempotencyKey: expect.any(String),
        });
        started = true;
        return json(201, visit(null));
      },
      [`${COMPLETE}${VISIT_ID}/complete`]: () => {
        completed = true;
        return json(200, visit("2026-12-10T10:20:00Z"));
      },
    });
    render(<CleanerWork now={NOW} session={session()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Scan the label" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Read the label" }));

    const done = await screen.findByRole("button", { name: "Done here" });
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "You are in Washroom 1" })
      ).toHaveFocus()
    );
    expect(window.localStorage.getItem("pwa-kit.install.janitor")).toContain(
      "value"
    );
    fireEvent.click(done);
    fireEvent.click(done);
    expect(await screen.findByText("Washroom 1 is done.")).toBeInTheDocument();
    expect(await screen.findByText("1 of 2")).toBeInTheDocument();
    expect(countCalls(spy, `${COMPLETE}${VISIT_ID}/complete`)).toBe(1);
  });

  it("says so when the area is not on the shift now, and starts no visit", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [START]: () => json(403, { detail: "no" }),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Scan the label" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Read the label" }));
    expect(await screen.findByText(RE_NOT_ON_SHIFT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(
      screen.getByRole("button", { name: "Scan the label" })
    ).toBeEnabled();
  });

  it("says when the label is not recognised", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [START]: () => json(422, { detail: "bad" }),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Scan the label" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Read the label" }));
    expect(await screen.findByText(RE_NOT_RECOGNISED)).toBeInTheDocument();
  });

  it("reports a problem with a category and words, once", async () => {
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [PROBLEMS]: async (request) => {
        expect(await request.json()).toEqual({
          areaId: 8,
          category: "spill",
          description: "Water on the floor",
          idempotencyKey: expect.any(String),
        });
        return json(201, {
          id: VISIT_ID,
          areaId: 8,
          areaCode: "a8",
          areaName: "Lobby",
          category: "spill",
          description: "Water on the floor",
          status: "open",
          reportedAt: "2026-12-10T10:00:00Z",
          resolvedAt: null,
          photos: [],
        });
      },
    });
    render(<CleanerWork now={NOW} session={session()} tab="reports" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Report a problem" })
    );
    fireEvent.click(await screen.findByRole("button", { name: "Lobby" }));
    fireEvent.click(screen.getByRole("radio", { name: "Spill or mess" }));
    fireEvent.change(
      screen.getByLabelText("In your words (only if you want)"),
      {
        target: { value: "Water on the floor" },
      }
    );
    const send = screen.getByRole("button", { name: "Send" });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(
      await screen.findByText("Your report was sent to your supervisor.")
    ).toBeInTheDocument();
    expect(countCalls(spy, PROBLEMS)).toBe(1);
  });

  it("keeps the form and says why when a report is refused", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [PROBLEMS]: () => json(403, { detail: "no" }),
    });
    render(<CleanerWork now={NOW} session={session()} tab="reports" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Report a problem" })
    );
    fireEvent.click(await screen.findByRole("button", { name: "Lobby" }));
    fireEvent.click(screen.getByRole("radio", { name: "Bad smell" }));
    fireEvent.change(
      screen.getByLabelText("In your words (only if you want)"),
      {
        target: { value: "Smell" },
      }
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(RE_NOT_ON_SHIFT)).toBeInTheDocument();
    expect(
      screen.getByLabelText("In your words (only if you want)")
    ).toHaveValue("Smell");
  });

  it("says to check the report, not the label, when a report is refused as invalid", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [PROBLEMS]: () => json(422, { detail: "bad" }),
    });
    render(<CleanerWork now={NOW} session={session()} tab="reports" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Report a problem" })
    );
    fireEvent.click(await screen.findByRole("button", { name: "Lobby" }));
    fireEvent.click(screen.getByRole("radio", { name: "Bad smell" }));
    fireEvent.change(
      screen.getByLabelText("In your words (only if you want)"),
      {
        target: { value: "Smell" },
      }
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText(
        "The report could not be sent. Check it and try again."
      )
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(RE_NOT_RECOGNISED);
    expect(document.body.textContent).not.toMatch(RE_EMAIL);
  });

  it("uses the open visit, whatever order the API lists two visits for one area", async () => {
    const older = {
      ...visit("2026-12-10T09:00:00Z"),
      id: SHIFT_ID.replace("9999", "8888"),
      startedAt: "2026-12-10T08:00:00Z",
    };
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, [older, visit(null)]),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    expect(
      await screen.findByRole("button", { name: RE_IN_AREA })
    ).toBeInTheDocument();
    expect(screen.getByText("0 of 2")).toBeInTheDocument();
  });

  it("keeps yesterday's overnight shift after midnight and lets its open visit be marked done", async () => {
    const overnight = {
      ...shift,
      workDate: "2026-12-09",
      startsAt: "22:00",
      endsAt: "06:00",
    };
    const open = { ...visit(null), startedAt: "2026-12-10T04:30:00Z" };
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [overnight]),
      [VISITS]: () => json(200, [open]),
      [`${COMPLETE}${VISIT_ID}/complete`]: () =>
        json(200, visit("2026-12-10T06:10:00Z")),
    });
    // 01:00 in Grenada on 10 December is 05:00 UTC.
    render(
      <CleanerWork
        now={() => new Date("2026-12-10T05:00:00Z")}
        session={session()}
      />
    );
    fireEvent.click(await screen.findByRole("button", { name: RE_IN_AREA }));
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    await waitFor(() =>
      expect(countCalls(spy, `${COMPLETE}${VISIT_ID}/complete`)).toBe(1)
    );
    const asked = new URL(
      spy.mock.calls.find(([r]) => r.url.includes("shift-assignments"))?.[0]
        .url ?? ""
    ).searchParams;
    expect(asked.get("from")).toBe("2026-12-09");
    expect(asked.get("to")).toBe("2026-12-11");
  });

  it("drops yesterday's finished shift with no open visit", async () => {
    const finished = { ...shift, workDate: "2026-12-09" };
    routeFetch({
      [SHIFTS]: () => json(200, [finished]),
      [VISITS]: () => json(200, []),
    });
    render(
      <CleanerWork
        now={() => new Date("2026-12-10T05:00:00Z")}
        session={session()}
      />
    );
    expect(await screen.findByText(RE_NO_SHIFT)).toBeInTheDocument();
  });

  it("shows an open visit from days ago, with no shift on screen, and lets it be marked done", async () => {
    const old = { ...visit(null), startedAt: "2026-12-07T10:00:00Z" };
    const spy = routeFetch({
      [SHIFTS]: () => json(200, []),
      [VISITS]: () => json(200, [old]),
      [`${COMPLETE}${VISIT_ID}/complete`]: () =>
        json(200, visit("2026-12-10T10:20:00Z")),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    expect(
      await screen.findByText("Still open from earlier")
    ).toBeInTheDocument();
    expect(screen.queryByText(RE_NO_SHIFT)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: RE_EARLIER }));
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    await waitFor(() =>
      expect(countCalls(spy, `${COMPLETE}${VISIT_ID}/complete`)).toBe(1)
    );
  });

  it("lists an open visit at an area taken off its shift, so it can be marked done", async () => {
    const removed = { ...visit(null), areaId: 99, areaName: "Old store room" };
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, [removed]),
    });
    render(<CleanerWork now={NOW} session={session()} />);
    expect(
      await screen.findByText("Still open from earlier")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Still open from earlier Old store room Since 6:00\u00a0am",
      })
    ).toBeInTheDocument();
  });

  it("lists what was sent on the Reports tab", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      "GET /api/v1/janitorial/me/problems": () =>
        json(200, [
          {
            id: VISIT_ID,
            areaId: 8,
            areaCode: "a8",
            areaName: "Lobby",
            category: "spill",
            description: "Water on the floor",
            status: "open",
            reportedAt: "2026-12-10T10:00:00Z",
            resolvedAt: null,
            photos: [],
          },
        ]),
    });
    render(<CleanerWork now={NOW} session={session()} tab="reports" />);
    expect(await screen.findByText("Water on the floor")).toBeInTheDocument();
  });

  it("offers Report a problem when the shift has areas", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
    });
    render(<CleanerWork now={NOW} session={session()} tab="reports" />);
    expect(
      await screen.findByRole("button", { name: "Report a problem" })
    ).toBeInTheDocument();
  });

  it("hides Report a problem, with a reason, when there are no areas to report on", async () => {
    const old = { ...visit(null), startedAt: "2026-12-07T10:00:00Z" };
    routeFetch({
      [SHIFTS]: () => json(200, []),
      [VISITS]: () => json(200, [old]),
    });
    render(<CleanerWork now={NOW} session={session()} tab="reports" />);
    expect(
      screen.queryByRole("button", { name: "Report a problem" })
    ).toBeNull();
    expect(
      await screen.findByText(
        "You can report a problem when you have a shift with areas."
      )
    ).toBeInTheDocument();
  });

  describe("time changes while Today stays open", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    it("opens and closes the clock-in button at the existing shift boundaries", async () => {
      vi.setSystemTime(new Date("2026-12-10T09:44:59Z"));
      const fetch = routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
      });
      await act(async () => {
        render(<CleanerWork session={session()} />);
        await vi.advanceTimersByTimeAsync(0);
      });
      const button = { name: "Clock in, Morning" };
      expect(screen.getByText(RE_MORNING)).toBeInTheDocument();
      expect(screen.queryByRole("button", button)).toBeNull();

      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByRole("button", button)).toBeEnabled();

      const untilClose = Date.parse("2026-12-10T18:30:00Z") - Date.now();
      await act(async () => vi.advanceTimersByTimeAsync(untilClose));
      expect(screen.getByRole("button", button)).toBeEnabled();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.queryByRole("button", button)).toBeNull();
      expect(countCalls(fetch, SHIFTS)).toBe(1);
    });

    it("points to a finished area's next round once its due time arrives", async () => {
      vi.setSystemTime(new Date("2026-12-10T15:59:59Z"));
      const [washroom, lobby] = shift.areas;
      const fetch = routeFetch({
        [SHIFTS]: () =>
          json(200, [
            {
              ...shift,
              areas: [
                { ...washroom, dueAt: "2026-12-10T16:00:00Z" },
                { ...lobby, dueAt: "2026-12-10T16:15:00Z" },
              ],
            },
          ]),
        [VISITS]: () => json(200, [visit("2026-12-10T10:05:00Z")]),
      });
      await act(async () => {
        render(<CleanerWork session={session()} />);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText("Go here next").parentElement).toHaveTextContent(
        "Lobby"
      );

      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByText("Go here again").parentElement).toHaveTextContent(
        "Washroom 1"
      );
      expect(countCalls(fetch, SHIFTS)).toBe(1);
    });
  });

  describe("clock-in", () => {
    const CLOCK_KEY = `${CLOCK}${SHIFT_ID}/clock-in`;
    const clockIn = (duplicate: boolean) => ({
      id: VISIT_ID,
      shiftAssignmentId: SHIFT_ID,
      clockedInAt: "2026-12-10T16:00:00Z",
      duplicate,
    });

    function open() {
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
      });
    }

    it("clocks in once with a key, and shows it", async () => {
      let body: unknown = null;
      const spy = routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: async (request) => {
          body = await request.json();
          return json(201, clockIn(false));
        },
      });
      render(<CleanerWork now={NOW} session={session()} />);
      const button = await screen.findByRole("button", {
        name: "Clock in, Morning",
      });
      fireEvent.click(button);
      fireEvent.click(button);
      expect(await screen.findByText(RE_CLOCKED_IN)).toBeInTheDocument();
      expect(countCalls(spy, CLOCK_KEY)).toBe(1);
      expect(body).toMatchObject({
        idempotencyKey: expect.any(String),
        deviceTime: "2026-12-10T16:00:00.000Z",
      });
      expect(
        screen.queryByRole("button", { name: "Clock in, Morning" })
      ).toBeNull();
    });

    it("treats a repeated clock-in (200 duplicate) as clocked in", async () => {
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: () => json(200, clockIn(true)),
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_CLOCKED_IN)).toBeInTheDocument();
    });

    it("treats a 409 as already clocked in", async () => {
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: () => json(409, { detail: "x" }),
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_CLOCKED_IN)).toBeInTheDocument();
    });

    it("explains a clock-in outside the window", async () => {
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: () => json(403, { detail: "This shift is not on now" }),
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_WINDOW)).toBeInTheDocument();
      expect(screen.queryByText(RE_ALREADY)).toBeNull();
    });

    it("offline: keeps the button, says no connection, and retries with the same key", async () => {
      const keys: unknown[] = [];
      let offline = true;
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: async (request) => {
          keys.push(
            ((await request.json()) as { idempotencyKey: string })
              .idempotencyKey
          );
          if (offline) {
            throw new TypeError("Failed to fetch");
          }
          return json(201, clockIn(false));
        },
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_OFFLINE)).toBeInTheDocument();
      offline = false;
      fireEvent.click(
        screen.getByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_CLOCKED_IN)).toBeInTheDocument();
      expect(keys).toHaveLength(2);
      expect(keys[0]).toBe(keys[1]);
      expect(Object.keys(window.localStorage)).toEqual(
        Object.keys(window.localStorage).filter((key) =>
          key.startsWith("pwa-kit.install.")
        )
      );
    });

    it("says the account cannot use Janitor on a 403 that is not the window", async () => {
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: () => json(403, { detail: "Not a cleaner" }),
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_CANNOT_USE)).toBeInTheDocument();
      expect(screen.queryByText(RE_WINDOW)).toBeNull();
    });

    it("422 asks for the phone's date and time; 404 asks to refresh, unreported", async () => {
      let status = 422;
      vi.mocked(reportError).mockClear();
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: () => json(status, { detail: "x" }),
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_PHONE_CLOCK)).toBeInTheDocument();
      status = 404;
      fireEvent.click(
        screen.getByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_REFRESH)).toBeInTheDocument();
      expect(reportError).not.toHaveBeenCalled();
    });

    it("a server error says something went wrong, is reported, and keeps the button", async () => {
      vi.mocked(reportError).mockClear();
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: () => json(500, { detail: "x" }),
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_WRONG)).toBeInTheDocument();
      expect(reportError).toHaveBeenCalled();
      expect(
        screen.getByRole("button", { name: "Clock in, Morning" })
      ).toBeEnabled();
    });

    it("a refused session (401 twice) says the session ended", async () => {
      routeFetch({
        [SHIFTS]: () => json(200, [shift]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: () => json(401, { detail: "x" }),
        "POST /api/v1/auth/sessions/refresh": () => json(401, { detail: "x" }),
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      expect(await screen.findByText(RE_ENDED)).toBeInTheDocument();
    });

    it("offers clock-in from 15 minutes before the start to 30 after the end, not outside", async () => {
      const cases: [string, boolean][] = [
        ["2026-12-10T09:44:00Z", false],
        ["2026-12-10T09:45:00Z", true],
        ["2026-12-10T18:30:00Z", true],
        ["2026-12-10T18:31:00Z", false],
      ];
      for (const [at, shown] of cases) {
        routeFetch({
          [SHIFTS]: () => json(200, [shift]),
          [VISITS]: () => json(200, []),
        });
        const view = render(
          <CleanerWork now={() => new Date(at)} session={session()} />
        );
        await screen.findByText(RE_MORNING);
        expect(
          screen.queryByRole("button", { name: "Clock in, Morning" }) !== null
        ).toBe(shown);
        view.unmount();
      }
    });

    it("gives two shifts different keys", async () => {
      const otherId = "88888888-2222-4333-8444-555555555555";
      const keys = new Map<string, string>();
      const other = { ...shift, id: otherId, shiftName: "Cover" };
      const handler = (id: string) => async (request: Request) => {
        keys.set(
          id,
          ((await request.json()) as { idempotencyKey: string }).idempotencyKey
        );
        return json(201, { ...clockIn(false), shiftAssignmentId: id });
      };
      routeFetch({
        [SHIFTS]: () => json(200, [shift, other]),
        [VISITS]: () => json(200, []),
        [CLOCK_KEY]: handler(SHIFT_ID),
        [`${CLOCK}${otherId}/clock-in`]: handler(otherId),
      });
      render(<CleanerWork now={NOW} session={session()} />);
      fireEvent.click(
        await screen.findByRole("button", { name: "Clock in, Morning" })
      );
      await waitFor(() => expect(keys.size).toBe(1));
      fireEvent.click(screen.getByRole("button", { name: "Clock in, Cover" }));
      await waitFor(() => expect(keys.size).toBe(2));
      expect(keys.get(SHIFT_ID)).not.toBe(keys.get(otherId));
    });

    it("offers no clock-in outside the shift window", async () => {
      open();
      render(
        <CleanerWork
          now={() => new Date("2026-12-10T23:00:00Z")}
          session={session()}
        />
      );
      await screen.findByText(RE_MORNING);
      expect(
        screen.queryByRole("button", { name: "Clock in, Morning" })
      ).toBeNull();
    });
  });
});
