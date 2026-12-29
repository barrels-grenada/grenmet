// @vitest-environment jsdom
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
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
import { memoryPhotos } from "@/lib/photo-store";
import { JanitorSession, parseLogin } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-queue";
import { workSender, workStore } from "@/lib/work-queue";
import type { Handler } from "@/test/janitor-fetch";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

// The whole walk through one area, with signed labels (`v1.<code>.<signature>`)
// so the phone can name the area with no signal.

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const label = vi.hoisted(() => ({ token: "v1.a7.sig" }));
vi.mock("@barrelsgd/pwa-kit/components/barcode-camera", () => ({
  BarcodeCamera: (props: {
    onRead: (value: string) => void;
    screen?: { leading: ReactNode; title: ReactNode };
  }) => (
    <>
      {props.screen?.leading}
      {props.screen?.title}
      <button
        onClick={() =>
          props.onRead(`https://janitor.example.test/a/${label.token}`)
        }
        type="button"
      >
        Read the label
      </button>
    </>
  ),
}));

const SHIFTS = "GET /api/v1/janitorial/me/shift-assignments";
const VISITS = "GET /api/v1/janitorial/me/visits";
const SETUP = "GET /api/v1/janitorial/me/photo-upload";
const START = "POST /api/v1/janitorial/me/visits";
const PROBLEMS = "POST /api/v1/janitorial/me/problems";
const MINE = "GET /api/v1/janitorial/me/problems";
const VISIT_ID = "11111111-2222-4333-8444-555555555555";
const COMPLETE = `POST /api/v1/janitorial/me/visits/${VISIT_ID}/complete`;
const SHIFT_ID = "99999999-2222-4333-8444-555555555555";
const OWNER = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const NOW = () => new Date("2026-12-10T16:00:00Z");

const RE_IN_AREA = /You are in Washroom 1/u;
const RE_SAVED_SCAN = /Your scan is saved on this phone/u;
const RE_SAVED = /Saved on this phone/u;
const RE_UNKNOWN = /label was not recognised/u;
const RE_JUDGED = /late|missed|due/iu;
const RE_OLD_LABEL = /old label/u;
const RE_NOT_SENT = /Your report about Washroom 1 was not sent/u;
const RE_BACK_TO_AREA = /Washroom 1$/u;
const RE_CLOCK = /date and time/u;
const RE_NOT_THEN = /not on your shift then/u;
const RE_REPORT_OLD = /too old to send/u;
const RE_ALL_DONE = /Every area on your list is done/u;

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

function problem(body: Record<string, unknown>) {
  return {
    id: VISIT_ID,
    areaId: body.areaId,
    areaCode: "a7",
    areaName: "Washroom 1",
    category: body.category,
    description: body.description,
    status: "open",
    reportedAt: "2026-12-10T10:00:00Z",
    resolvedAt: null,
    photos: [],
  };
}

/** A server that remembers one visit, the way the API does: one per key. */
function server(overrides: Record<string, Handler> = {}) {
  const seen = { keys: new Set<string>(), starts: [] as unknown[] };
  let current: ReturnType<typeof visit> | null = null;
  const spy = routeFetch({
    [SHIFTS]: () => json(200, [shift]),
    [VISITS]: () => json(200, current ? [current] : []),
    [SETUP]: () => json(200, { ready: false, organisationId: null }),
    [MINE]: () => json(200, []),
    [START]: async (request) => {
      const body = (await request.json()) as { idempotencyKey: string };
      seen.keys.add(body.idempotencyKey);
      seen.starts.push(body);
      current ??= visit(null);
      return json(201, current);
    },
    [COMPLETE]: () => {
      current = visit("2026-12-10T10:20:00Z");
      return json(200, current);
    },
    ...overrides,
  });
  return { seen, spy };
}

function setOnline(value: boolean) {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(value);
}

function setup(tab: "today" | "reports" = "today") {
  const session = new JanitorSession({ origin: ORIGIN, storage: null });
  session.adopt(parseLogin(loginBody({})));
  const photos = memoryPhotos();
  const queue = createWorkOutbox<WorkPayload>({
    ownerId: OWNER,
    send: workSender(session, photos),
    store: workStore(OWNER),
  });
  const onWholeScreen = vi.fn();
  const element = (next: "today" | "reports" | "me") => (
    <CleanerWork
      now={NOW}
      onWholeScreen={onWholeScreen}
      ownerId={OWNER}
      photos={photos}
      queue={queue}
      session={session}
      tab={next}
    />
  );
  const view = render(element(tab));
  return {
    onWholeScreen,
    queue,
    switchTo: (next: "today" | "reports" | "me") =>
      view.rerender(element(next)),
  };
}

async function scan() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Scan the label" })
  );
  fireEvent.click(screen.getByRole("button", { name: "Read the label" }));
}

beforeEach(() => {
  label.token = "v1.a7.sig";
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Today", () => {
  it("names the next area and never says late, due or missed", async () => {
    server();
    setup();
    expect(
      (await screen.findByText("Go here next")).parentElement
    ).toHaveTextContent("Washroom 1");
    expect(document.body.textContent).not.toMatch(RE_JUDGED);
  });

  it("folds the done areas away and opens them", async () => {
    server({ [VISITS]: () => json(200, [visit("2026-12-10T10:20:00Z")]) });
    setup();
    const fold = await screen.findByRole("button", { name: "1 done" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Done 6:20 am")).not.toBeVisible();
    fireEvent.click(fold);
    expect(screen.getByText("Done 6:20 am")).toBeVisible();
  });

  it("still shows the day after another tab, with no signal", async () => {
    server();
    const { switchTo } = setup();
    await screen.findByText("Go here next");
    routeFetch({});
    setOnline(false);
    switchTo("me");
    expect(screen.queryByText("Go here next")).toBeNull();
    switchTo("today");
    expect(screen.getByText("Go here next")).toBeInTheDocument();
  });
});

describe("due times", () => {
  const [washroom, lobby] = shift.areas;
  const list = (first: string | null, second: string | null) => () =>
    json(200, [
      {
        ...shift,
        areas: [
          { ...washroom, dueAt: first },
          { ...lobby, dueAt: second },
        ],
      },
    ]);

  it("sends the cleaner to the area that is due first, and says by when", async () => {
    server({ [SHIFTS]: list(null, "2026-12-10T17:00:00Z") });
    setup();
    const card = (await screen.findByText("Go here next")).parentElement;
    expect(card).toHaveTextContent("Lobby");
    expect(card).toHaveTextContent("By 1:00 pm");
    expect(document.body.textContent).not.toMatch(RE_JUDGED);
  });

  it("asks for another round when one is due before the areas not seen yet", async () => {
    server({
      [SHIFTS]: list("2026-12-10T15:30:00Z", "2026-12-10T17:00:00Z"),
      [VISITS]: () => json(200, [visit("2026-12-10T10:20:00Z")]),
    });
    setup();
    const card = (await screen.findByText("Go here again")).parentElement;
    expect(card).toHaveTextContent("Washroom 1");
    expect(card).toHaveTextContent("By 11:30 am");
    expect(screen.getByText("Next round by 11:30 am")).toBeInTheDocument();
    // Past its time, and still nobody is told off: only the server can know.
    expect(document.body.textContent).not.toMatch(RE_JUDGED);
  });

  it("does not go back to a finished area by its old time when the list fails", async () => {
    const early = list("2026-12-10T14:00:00Z", "2026-12-10T17:00:00Z");
    let failing = false;
    server({ [SHIFTS]: () => (failing ? json(503, {}) : early()) });
    setup();
    await scan();
    await screen.findByRole("heading", { name: "You are in Washroom 1" });
    failing = true;
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    const card = (await screen.findByText("Go here next")).parentElement;
    expect(card).toHaveTextContent("Lobby");
    expect(screen.queryByText("Go here again")).toBeNull();
  });

  it("does not say all done while a next round is to come", async () => {
    server({
      [SHIFTS]: () =>
        json(200, [
          { ...shift, areas: [{ ...washroom, dueAt: "2026-12-10T17:00:00Z" }] },
        ]),
      [VISITS]: () => json(200, [visit("2026-12-10T10:20:00Z")]),
    });
    setup();
    expect(await screen.findByText("Go here again")).toBeInTheDocument();
    expect(screen.getByText("1 of 1")).toBeInTheDocument();
    expect(screen.queryByText(RE_ALL_DONE)).toBeNull();
  });

  it("leaves a later round alone while an area has not been seen", async () => {
    server({
      [SHIFTS]: list("2026-12-10T16:30:00Z", null),
      [VISITS]: () => json(200, [visit("2026-12-10T10:20:00Z")]),
    });
    setup();
    expect(
      (await screen.findByText("Go here next")).parentElement
    ).toHaveTextContent("Lobby");
  });
});

describe("one area, with signal", () => {
  it("says so for an old label and asks the server nothing", async () => {
    label.token = "GND-A0010";
    const { spy } = server();
    setup();
    await scan();
    expect(await screen.findByRole("alert")).toHaveTextContent(RE_OLD_LABEL);
    expect(countCalls(spy, START)).toBe(0);
  });

  it("points at the phone's clock when the server finds the scan too old", async () => {
    server({
      [START]: () => json(422, { detail: "This scan is too old to send" }),
    });
    setup();
    await scan();
    expect(await screen.findByRole("alert")).toHaveTextContent(RE_CLOCK);
  });

  it("scan, area screen on the whole phone, done, and on to the next area", async () => {
    const { spy } = server();
    const { onWholeScreen } = setup();
    await scan();
    // The heading takes the focus just after it is on the page.
    const title = await screen.findByRole("heading", {
      name: "You are in Washroom 1",
    });
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.getByText("Since 6:00 am")).toBeInTheDocument();
    expect(onWholeScreen).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    expect(await screen.findByText("Washroom 1 is done.")).toBeInTheDocument();
    // The page around it is told just after the words are on the page.
    await waitFor(() => expect(onWholeScreen).toHaveBeenLastCalledWith(false));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Today" })).toHaveFocus()
    );
    await waitFor(() =>
      expect(screen.getByText("Go here next").parentElement).toHaveTextContent(
        "Lobby"
      )
    );
    expect(countCalls(spy, COMPLETE)).toBe(1);
  });

  it("starts a new visit after Done, also when the list did not load again", async () => {
    let failing = false;
    const { seen } = server({
      [SHIFTS]: () => (failing ? json(503, {}) : json(200, [shift])),
    });
    setup();
    await scan();
    await screen.findByRole("heading", { name: "You are in Washroom 1" });
    failing = true;
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    expect(await screen.findByText("Washroom 1 is done.")).toBeInTheDocument();
    expect(screen.getByText("Done 6:20 am")).toBeInTheDocument();
    await scan();
    await waitFor(() => expect(seen.keys.size).toBe(2));
  });

  it("does not let an old answer open a finished visit again", async () => {
    // The first recovery after a 409 answers last, with the visit still open.
    const old = Promise.withResolvers<Response>();
    const open = () => json(200, [visit(null)]);
    const lists = [json(200, []), old.promise];
    let finished = false;
    let starts = 0;
    const { spy } = server({
      [START]: () => {
        starts += 1;
        return json(409, { detail: "x" });
      },
      [VISITS]: () =>
        lists.shift() ??
        (finished ? json(200, [visit("2026-12-10T10:20:00Z")]) : open()),
    });
    setup();
    await scan();
    await waitFor(() => expect(countCalls(spy, VISITS)).toBe(2));
    // Back, and the same label again: this answer is quick.
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    await scan();
    fireEvent.click(await screen.findByRole("button", { name: "Done here" }));
    finished = true;
    await screen.findByText("Washroom 1 is done.");
    await act(async () => {
      old.resolve(open());
      await old.promise;
    });
    expect(screen.queryByText(RE_IN_AREA)).toBeNull();
    await scan();
    await waitFor(() => expect(starts).toBe(3));
  });

  it("goes back to the area it was in, from its card and from a second scan", async () => {
    const { spy } = server();
    setup();
    await scan();
    await screen.findByRole("button", { name: "Done here" });
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    fireEvent.click(await screen.findByRole("button", { name: RE_IN_AREA }));
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    await scan();
    expect(
      await screen.findByRole("button", { name: "Done here" })
    ).toBeInTheDocument();
    expect(countCalls(spy, START)).toBe(1);
  });

  it("opens the visit the server already has instead of a dead end", async () => {
    let calls = 0;
    server({
      [START]: () => json(409, { detail: "open" }),
      [VISITS]: () => {
        calls += 1;
        return json(200, calls === 1 ? [] : [visit(null)]);
      },
    });
    setup();
    await scan();
    expect(
      await screen.findByRole("heading", { name: "You are in Washroom 1" })
    ).toBeInTheDocument();
  });

  it("says all done when nothing is left", async () => {
    server({
      [SHIFTS]: () => json(200, [{ ...shift, areas: [shift.areas[0]] }]),
      [VISITS]: () => json(200, [visit("2026-12-10T10:20:00Z")]),
    });
    setup();
    expect(await screen.findByText(RE_ALL_DONE)).toBeInTheDocument();
    expect(screen.queryByText("Go here next")).toBeNull();
  });
});

describe("one area, with no signal", () => {
  it("keeps the first round when the same area is scanned again before it was sent", async () => {
    // As the API does it: one visit per key, and one open visit per area.
    const visits = new Map<string, ReturnType<typeof visit>>();
    const slow = Promise.withResolvers<null>();
    let refused = 0;
    const FIRST_ID = `1${VISIT_ID.slice(1)}`;
    const visitDone = (one: ReturnType<typeof visit>) => ({
      ...one,
      completedAt: "2026-12-10T10:20:00Z",
    });
    server({
      [VISITS]: () => json(200, [...visits.values()]),
      [START]: async (request) => {
        const { idempotencyKey } = (await request.json()) as {
          idempotencyKey: string;
        };
        await slow.promise;
        const known = visits.get(idempotencyKey);
        if (known) {
          return json(201, known);
        }
        if ([...visits.values()].some((one) => one.completedAt === null)) {
          refused += 1;
          return json(409, { detail: "open" });
        }
        const id = `${visits.size + 1}${VISIT_ID.slice(1)}`;
        const made = { ...visit(null), id };
        visits.set(idempotencyKey, made);
        return json(201, made);
      },
      [COMPLETE.replace(VISIT_ID, FIRST_ID)]: () => {
        for (const [key, one] of visits) {
          if (one.id === FIRST_ID) {
            visits.set(key, visitDone(one));
          }
        }
        return json(200, visitDone({ ...visit(null), id: FIRST_ID }));
      },
    });
    const { queue } = setup();
    await screen.findByText("Go here next");
    setOnline(false);
    await scan();
    fireEvent.click(await screen.findByRole("button", { name: "Done here" }));
    await screen.findByText("Washroom 1 is saved as done. It sends by itself.");
    setOnline(true);
    const sending = queue.flush();
    // The second round, while the first is still on its way.
    await scan();
    expect(
      await screen.findByRole("heading", { name: "You are in Washroom 1" })
    ).toBeInTheDocument();
    slow.resolve(null);
    await act(() => sending);
    await waitFor(() => expect(queue.list()).toEqual([]));
    expect(refused).toBe(0);
    expect([...visits.values()].map((one) => one.completedAt)).toEqual([
      "2026-12-10T10:20:00Z",
      null,
    ]);
  });

  it("scans, marks done and sends one visit when the signal is back", async () => {
    const { seen, spy } = server();
    const { queue } = setup();
    await screen.findByText("Go here next");
    setOnline(false);
    await scan();
    expect(
      await screen.findByRole("heading", { name: "You are in Washroom 1" })
    ).toBeInTheDocument();
    expect(screen.getByText(RE_SAVED_SCAN)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    expect(
      await screen.findByText(
        "Washroom 1 is saved as done. It sends by itself."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Done, waiting to send")).toBeInTheDocument();
    expect(countCalls(spy, START) + countCalls(spy, COMPLETE)).toBe(0);

    setOnline(true);
    await queue.flush();
    await queue.flush();
    // The start is asked again to learn the visit's id: same key, so one visit.
    expect(seen.keys.size).toBe(1);
    // The scan's own time goes along, so it counts for the shift it was made on.
    expect(seen.starts[0]).toMatchObject({
      qrToken: "v1.a7.sig",
      scannedAt: "2026-12-10T16:00:00.000Z",
    });
    expect(countCalls(spy, COMPLETE)).toBe(1);
    expect(queue.list()).toEqual([]);
    expect(await screen.findByText("Done 6:20 am")).toBeInTheDocument();
  });

  it("stays in the area when the scan goes out meanwhile, and Done still works", async () => {
    const { seen, spy } = server();
    const { queue } = setup();
    await screen.findByText("Go here next");
    setOnline(false);
    await scan();
    await screen.findByText(RE_SAVED_SCAN);
    setOnline(true);
    await queue.flush();
    await waitFor(() => expect(screen.queryByText(RE_SAVED_SCAN)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    expect(await screen.findByText("Washroom 1 is done.")).toBeInTheDocument();
    expect(countCalls(spy, COMPLETE)).toBe(1);
    expect(seen.keys.size).toBe(1);
  });

  it("does not take another visit at the same door for a refused scan", async () => {
    // Started on another phone; this one learns of it only with the refusal.
    const other = {
      ...visit(null),
      id: "22222222-2222-4333-8444-555555555555",
    };
    let visits: unknown[] = [];
    const { spy } = server({
      [START]: () => {
        visits = [other];
        return json(409, { detail: "x" });
      },
      [VISITS]: () => json(200, visits),
    });
    const { queue } = setup();
    await screen.findByText("Go here next");
    setOnline(false);
    await scan();
    await screen.findByText(RE_SAVED_SCAN);
    setOnline(true);
    await queue.flush();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await waitFor(() => expect(countCalls(spy, VISITS)).toBe(2));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Done here" })).toBeNull();
  });

  it("does not show an answer to somebody else's work", async () => {
    server();
    const { queue } = setup();
    await screen.findByText("Go here next");
    const session = new JanitorSession({ origin: ORIGIN, storage: null });
    const login = loginBody({});
    const other = "11111111-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
    session.adopt(parseLogin({ ...login, user: { ...login.user, id: other } }));
    const send = workSender(session, memoryPhotos());
    const sent = await act(() =>
      send({
        key: "k",
        kind: "scan",
        ownerId: other,
        payload: { qrToken: "v1.a7.sig", type: "scan" },
        status: "pending",
        storedAt: NOW().toISOString(),
      })
    );
    expect(sent).toEqual({ outcome: "sent" });
    expect(queue.list()).toEqual([]);
    expect(screen.queryByText(RE_IN_AREA)).toBeNull();
    expect(screen.getByText("Go here next")).toBeInTheDocument();
  });

  it("finishes the visit its own scan became, with no list to say so", async () => {
    let failing = false;
    const { spy } = server({
      [SHIFTS]: () => (failing ? json(503, {}) : json(200, [shift])),
    });
    const { queue } = setup();
    await screen.findByText("Go here next");
    setOnline(false);
    await scan();
    await screen.findByText(RE_SAVED_SCAN);
    failing = true;
    setOnline(true);
    await queue.flush();
    await waitFor(() => expect(screen.queryByText(RE_SAVED_SCAN)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    expect(await screen.findByText("Washroom 1 is done.")).toBeInTheDocument();
    expect(countCalls(spy, START)).toBe(1);
    expect(countCalls(spy, COMPLETE)).toBe(1);
  });

  it("knows a done that went out by itself, also when the list does not load", async () => {
    let failing = false;
    const { seen } = server({
      [SHIFTS]: () => (failing ? json(503, {}) : json(200, [shift])),
    });
    const { queue } = setup();
    await screen.findByText("Go here next");
    await scan();
    await screen.findByRole("heading", { name: "You are in Washroom 1" });
    setOnline(false);
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    await screen.findByText("Done, waiting to send");
    failing = true;
    setOnline(true);
    await queue.flush();
    expect(await screen.findByText("Done 6:20 am")).toBeInTheDocument();
    await scan();
    await waitFor(() => expect(seen.keys.size).toBe(2));
  });

  it("says so in the area when the server refuses the waiting scan", async () => {
    server({ [START]: () => json(422, { detail: "x" }) });
    const { queue } = setup();
    await screen.findByText("Go here next");
    setOnline(false);
    await scan();
    await screen.findByText(RE_SAVED_SCAN);
    setOnline(true);
    await queue.flush();
    expect(await screen.findByRole("alert")).toHaveTextContent(RE_UNKNOWN);
    expect(screen.queryByRole("button", { name: "Done here" })).toBeNull();
  });
});

describe("a problem in the area", () => {
  async function openForm() {
    await scan();
    fireEvent.click(
      await screen.findByRole("button", { name: "Something is wrong here" })
    );
  }

  it("needs only a kind: the area is known and no words are made up", async () => {
    const bodies: Record<string, unknown>[] = [];
    server({
      [PROBLEMS]: async (request) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        return json(201, problem(body));
      },
    });
    setup();
    await openForm();
    expect(screen.getByText("In Washroom 1")).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(7);
    fireEvent.click(screen.getByRole("radio", { name: "Something broken" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText("Your report was sent to your supervisor.")
    ).toBeInTheDocument();
    // Back in the room, not in the list.
    expect(screen.getByRole("button", { name: "Done here" })).toBeEnabled();
    expect(bodies).toEqual([
      {
        areaId: 7,
        category: "broken_fixture",
        description: "",
        idempotencyKey: expect.any(String),
      },
    ]);
  });

  it("goes back one screen for each Back of the phone", async () => {
    server();
    setup();
    await openForm();
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(2));
    window.history.back();
    expect(
      await screen.findByRole("button", { name: "Done here" })
    ).toBeEnabled();
    window.history.back();
    expect(
      await screen.findByRole("heading", { name: "Today" })
    ).toBeInTheDocument();
    await waitFor(() => expect(window.history.state?.pwaStep ?? 0).toBe(0));
  });

  it("asks for a kind when Send comes first, and sends nothing", async () => {
    const { spy } = server();
    setup();
    await openForm();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Choose what is wrong first."
    );
    expect(screen.getByRole("radio", { name: "Spill or mess" })).toHaveFocus();
    expect(countCalls(spy, PROBLEMS)).toBe(0);
  });

  it("says a report was refused also to someone who went back", async () => {
    const gate = Promise.withResolvers<Response>();
    server({ [PROBLEMS]: () => gate.promise });
    setup();
    await openForm();
    fireEvent.click(screen.getByRole("radio", { name: "Something broken" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.click(screen.getByRole("button", { name: RE_BACK_TO_AREA }));
    gate.resolve(json(403, { detail: "x" }));
    expect(await screen.findByText(RE_NOT_SENT)).toBeInTheDocument();
  });

  it("keeps a report the server could not take, and files it once later", async () => {
    let up = false;
    const keys: unknown[] = [];
    server({
      [PROBLEMS]: async (request) => {
        const body = (await request.json()) as Record<string, unknown>;
        keys.push(body.idempotencyKey);
        return up ? json(201, problem(body)) : json(500, { detail: "x" });
      },
    });
    const { queue } = setup();
    await openForm();
    fireEvent.click(screen.getByRole("radio", { name: "Pests" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(RE_SAVED)).toBeInTheDocument();
    up = true;
    await queue.flush();
    expect(queue.list()).toEqual([]);
    expect(new Set(keys).size).toBe(1);
  });

  /** One report made without signal at 12:00, then sent when the signal is back. */
  async function sendLater(answer: Handler) {
    server({ [PROBLEMS]: answer });
    const { queue } = setup();
    await screen.findByText("Go here next");
    setOnline(false);
    await openForm();
    fireEvent.click(screen.getByRole("radio", { name: "Pests" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(RE_SAVED);
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    setOnline(true);
    await queue.flush();
    return queue;
  }

  it("sends a report that waited with the time it was made", async () => {
    const bodies: Record<string, unknown>[] = [];
    const queue = await sendLater(async (request) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return json(201, problem(body));
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ scannedAt: "2026-12-10T16:00:00.000Z" });
    expect(queue.list()).toEqual([]);
  });

  it.each([
    [403, "This area is not on one of your shifts", RE_NOT_THEN],
    [422, "This scan is too old to send", RE_REPORT_OLD],
  ])(
    "keeps a refused report (%i) on screen until it is read",
    async (status, detail, words) => {
      const queue = await sendLater(() => json(status, { detail }));
      const alert = await screen.findByText(words);
      expect(alert).toHaveTextContent("Problem report, Washroom 1");
      expect(alert).toHaveTextContent("Tell your supervisor");
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.queryByText(words)).toBeNull();
      expect(queue.list()).toEqual([]);
    }
  );

  it("shows a waiting report on the Reports tab", async () => {
    server();
    const { switchTo } = setup();
    await screen.findByText("Go here next");
    setOnline(false);
    await openForm();
    fireEvent.click(screen.getByRole("radio", { name: "Pests" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(RE_SAVED);
    fireEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    switchTo("reports");
    expect(
      await screen.findByRole("heading", { name: "Pests, Washroom 1" })
    ).toBeInTheDocument();
    expect(screen.getByText("Waiting to send")).toBeInTheDocument();
  });
});
