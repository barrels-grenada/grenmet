// @vitest-environment jsdom
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CleanerWork } from "@/components/cleaner-work";
import { JanitorSession, parseLogin } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-queue";
import { deleteJobs, workSender, workStore } from "@/lib/work-queue";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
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
const VISIT_ID = "11111111-2222-4333-8444-555555555555";
const COMPLETE = `POST /api/v1/janitorial/me/visits/${VISIT_ID}/complete`;
const SHIFT_ID = "99999999-2222-4333-8444-555555555555";
const OWNER = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const NOW = () => new Date("2026-12-10T16:00:00Z");

const RE_IN_AREA = /You are in Washroom 1/u;
const RE_SAVED = /Saved on this phone/u;
const RE_WAITING = /1 waiting to send/u;
const RE_OPEN = /already had a visit open/u;
const RE_REFUSED = /label was not recognised/u;

const shift = {
  id: SHIFT_ID,
  workDate: "2026-12-10",
  shiftName: "Morning",
  startsAt: "06:00",
  endsAt: "14:00",
  zoneId: 1,
  zoneName: "Terminal",
  note: null,
  areas: [{ id: 7, code: "a7", name: "Washroom 1", buildingId: 1 }],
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

function problemBody() {
  return {
    id: VISIT_ID,
    areaId: 7,
    areaCode: "a7",
    areaName: "Washroom 1",
    category: "spill",
    description: "Water",
    status: "open",
    reportedAt: "2026-12-10T10:00:00Z",
    resolvedAt: null,
    photos: [],
  };
}

function setOnline(value: boolean) {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(value);
}

function setup(tab: "today" | "reports" = "today") {
  const session = new JanitorSession({ origin: ORIGIN, storage: null });
  session.adopt(parseLogin(loginBody({})));
  const queue = createWorkOutbox<WorkPayload>({
    ownerId: OWNER,
    send: workSender(session),
    store: workStore(OWNER),
  });
  const view = render(
    <CleanerWork now={NOW} queue={queue} session={session} tab={tab} />
  );
  return { queue, view };
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function scan() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Scan the label" })
  );
  fireEvent.click(screen.getByRole("button", { name: "Read the label" }));
}

describe("Today with no signal", () => {
  it("keeps a scanned label and sends the visit once when the signal returns", async () => {
    let started = false;
    const sentKeys: string[] = [];
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, started ? [visit(null)] : []),
      [START]: async (request) => {
        const body = (await request.json()) as {
          idempotencyKey: string;
          qrToken: string;
        };
        expect(body.qrToken).toBe("v1.x1.sig");
        sentKeys.push(body.idempotencyKey);
        started = true;
        return json(201, visit(null));
      },
    });
    const { queue } = setup();
    await screen.findByText("Washroom 1");
    setOnline(false);
    await scan();
    expect(await screen.findByText(RE_SAVED)).toBeInTheDocument();
    expect(await screen.findByText(RE_WAITING)).toBeInTheDocument();
    expect(countCalls(spy, START)).toBe(0);
    // The queue sits in localStorage under the person's id, so closing the app keeps it.
    expect(window.localStorage.getItem(`janitor.work.${OWNER}`)).toContain(
      "v1.x1.sig"
    );
    expect(Object.keys(window.sessionStorage)).not.toContain(
      `janitor.work.${OWNER}`
    );

    const waitingKey = queue.list()[0]?.key;
    setOnline(true);
    await queue.flush();
    await queue.flush();
    expect(countCalls(spy, START)).toBe(1);
    expect(sentKeys).toEqual([waitingKey]);
    expect(
      await screen.findByRole("button", { name: RE_IN_AREA })
    ).toBeInTheDocument();
    expect(screen.queryByText(RE_WAITING)).toBeNull();
  });

  it("queues a scan when the call itself fails for want of signal", async () => {
    let up = false;
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [START]: () => {
        if (!up) {
          throw new TypeError("Failed to fetch");
        }
        return json(201, visit(null));
      },
    });
    const { queue } = setup();
    await scan();
    expect(await screen.findByText(RE_SAVED)).toBeInTheDocument();
    up = true;
    await queue.flush();
    await waitFor(() => expect(queue.list()).toHaveLength(0));
    expect(countCalls(spy, START)).toBeGreaterThanOrEqual(2);
  });

  it("files an offline report once, with the key kept from the first try", async () => {
    const keys: string[] = [];
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [PROBLEMS]: async (request) => {
        const body = (await request.json()) as { idempotencyKey: string };
        keys.push(body.idempotencyKey);
        return json(201, problemBody());
      },
    });
    const { queue } = setup("reports");
    fireEvent.click(
      await screen.findByRole("button", { name: "Report a problem" })
    );
    setOnline(false);
    fireEvent.click(screen.getByRole("radio", { name: "Spill or mess" }));
    fireEvent.change(
      screen.getByLabelText("In your words (only if you want)"),
      {
        target: { value: "Water" },
      }
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(RE_SAVED)).toBeInTheDocument();
    expect(countCalls(spy, PROBLEMS)).toBe(0);
    const waitingKey = queue.list()[0]?.key;
    setOnline(true);
    await queue.flush();
    await queue.flush();
    expect(keys).toEqual([waitingKey]);
    expect(queue.list()).toEqual([]);
  });

  it("marks a visit done offline and says it is waiting", async () => {
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, [visit(null)]),
      [COMPLETE]: () => json(200, visit("2026-12-10T10:20:00Z")),
    });
    const { queue } = setup();
    fireEvent.click(await screen.findByRole("button", { name: RE_IN_AREA }));
    setOnline(false);
    fireEvent.click(screen.getByRole("button", { name: "Done here" }));
    expect(
      await screen.findByText("Done, waiting to send")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RE_IN_AREA })).toBeNull();
    expect(countCalls(spy, COMPLETE)).toBe(0);
    setOnline(true);
    await queue.flush();
    expect(countCalls(spy, COMPLETE)).toBe(1);
  });

  it("shows what the server refused after reconnect, and lets it be dismissed", async () => {
    const spy = routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [START]: () => json(422, { detail: "x" }),
    });
    const { queue } = setup();
    await screen.findByText("Washroom 1");
    setOnline(false);
    await scan();
    await screen.findByText(RE_SAVED);
    setOnline(true);
    await queue.flush();
    expect(await screen.findByText(RE_REFUSED)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(RE_REFUSED)).toBeNull();
    expect(countCalls(spy, START)).toBe(1);
  });

  it("tells the cleaner when a replayed scan finds a visit already open", async () => {
    routeFetch({
      [SHIFTS]: () => json(200, [shift]),
      [VISITS]: () => json(200, []),
      [START]: () => json(409, { detail: "open" }),
    });
    const { queue } = setup();
    await screen.findByText("Washroom 1");
    setOnline(false);
    await scan();
    await screen.findByText(RE_SAVED);
    setOnline(true);
    await queue.flush();
    expect(await screen.findByText(RE_OPEN)).toBeInTheDocument();
  });

  it("keeps the list on screen when a refresh fails after signal is lost", async () => {
    let fail = false;
    const spy = routeFetch({
      [SHIFTS]: () => (fail ? json(500, { detail: "x" }) : json(200, [shift])),
      [VISITS]: () => json(200, []),
      [START]: () => json(201, visit(null)),
    });
    const { queue } = setup();
    await screen.findByText("Washroom 1");
    fail = true;
    setOnline(false);
    await queue.enqueue("scan", { type: "scan", qrToken: "x" });
    setOnline(true);
    // Sending lowers the waiting count, which reloads Today; that load fails.
    await queue.flush();
    await waitFor(() => expect(countCalls(spy, SHIFTS)).toBe(2));
    expect(screen.getByText("Washroom 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("deletes only the counted jobs, and keeps one that came in later", () => {
    const job = (key: string, ownerId: string) => ({
      key,
      kind: "scan",
      ownerId,
      payload: { qrToken: "x", type: "scan" },
      status: "pending",
      storedAt: new Date().toISOString(),
    });
    const mine = `janitor.work.${OWNER}`;
    window.localStorage.setItem(
      mine,
      JSON.stringify([job("a", OWNER), job("later", OWNER)])
    );
    window.localStorage.setItem(
      "janitor.work.person-a",
      JSON.stringify([job("a", "person-a")])
    );
    window.localStorage.setItem("pwa-kit.install.janitor", "x");
    deleteJobs([{ key: "a", ownerId: OWNER, refused: false }]);
    const left = JSON.parse(window.localStorage.getItem(mine) ?? "[]");
    expect(left.map((row: { key: string }) => row.key)).toEqual(["later"]);
    expect(window.localStorage.getItem("janitor.work.person-a")).toContain("a");
    expect(window.localStorage.getItem("pwa-kit.install.janitor")).toBe("x");
  });
});
