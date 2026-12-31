// @vitest-environment jsdom
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MyReports } from "@/components/my-reports";
import type { ReportView } from "@/lib/reports";
import { JanitorSession, parseLogin } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-queue";
import { workStore } from "@/lib/work-queue";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const LIST = "GET /api/v1/janitorial/me/problems";
const OWNER = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const NOW = () => new Date("2026-12-10T16:00:00Z");
const RE_NONE = /You have not reported anything/u;
const RE_TRY = /Try again/u;
const RE_OFFLINE = /No connection/u;
const RE_WRONG = /Something went wrong/u;
const RE_WITH = /^With /u;

const report = {
  id: "11111111-2222-4333-8444-555555555555",
  areaId: 8,
  areaCode: "a8",
  areaName: "Lobby",
  category: "spill",
  description: "Water on the floor",
  status: "open",
  reportedAt: "2026-12-10T10:00:00Z",
  resolvedAt: null,
  photos: [],
};

const sorted = {
  ...report,
  id: "21111111-2222-4333-8444-555555555555",
  areaName: "Washroom 1",
  category: "broken_fixture",
  // Sent without words.
  description: "",
  status: "resolved",
  reportedAt: "2026-12-09T13:12:00Z",
  resolvedAt: "2026-12-10T12:00:00Z",
  photos: [
    {
      id: "31111111-2222-4333-8444-555555555555",
      fileId: "41111111-2222-4333-8444-555555555555",
      organisationId: "example-cleaning",
      createdAt: "2026-12-09T13:12:05Z",
    },
  ],
};

const view: ReportView = {
  areaName: "Lobby",
  handledSince: null,
  handler: null,
  id: "one",
  kind: "Spill or mess",
  photos: 0,
  reportedAt: "2026-12-10T10:00:00Z",
  sortedAt: null,
  sortedBy: null,
  state: "sent",
  words: "Water on the floor",
};

function session(): JanitorSession {
  const next = new JanitorSession({ origin: ORIGIN, storage: null });
  next.adopt(parseLogin(loginBody({})));
  return next;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("My reports", () => {
  it("keeps the newer list when the first answer comes last", async () => {
    const first = Promise.withResolvers<Response>();
    const answers = [first.promise, Promise.resolve(json(200, [report]))];
    const spy = routeFetch({
      [LIST]: () => answers.shift() ?? json(200, []),
      [`${LIST.replace("GET", "POST")}`]: () => json(201, report),
    });
    const queue = createWorkOutbox<WorkPayload>({
      ownerId: OWNER,
      send: () => Promise.resolve({ outcome: "sent" }),
      store: workStore(OWNER, null),
    });
    const payload: WorkPayload = {
      areaId: 8,
      areaName: "Lobby",
      category: "spill",
      description: "",
      type: "report",
    };
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    await queue.enqueue("report", payload);
    render(<MyReports now={NOW} queue={queue} session={session()} />);
    await waitFor(() => expect(countCalls(spy, LIST)).toBe(1));
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    await act(() => queue.flush());
    expect(await screen.findByText("Water on the floor")).toBeInTheDocument();
    await act(async () => {
      first.resolve(json(200, []));
      await first.promise;
    });
    expect(screen.getByText("Water on the floor")).toBeInTheDocument();
  });

  it("lists what is not sorted first, then the sorted ones with their time", async () => {
    // The server's order must not matter.
    routeFetch({ [LIST]: () => json(200, [sorted, report]) });
    render(<MyReports now={NOW} session={session()} />);
    expect(
      await screen.findByRole("heading", { name: "Not sorted yet, 1" })
    ).toBeInTheDocument();
    const [open, done] = screen.getAllByRole("listitem");
    if (!(open && done)) {
      throw new Error("two reports expected");
    }
    expect(
      within(open).getByRole("heading", { name: "Spill or mess, Lobby" })
    ).toBeInTheDocument();
    expect(within(open).getByText("Water on the floor")).toBeInTheDocument();
    expect(open).toHaveTextContent("Reported today 6:00 am");
    expect(open).toHaveTextContent("Sent to your supervisor");
    expect(
      within(done).getByRole("heading", {
        name: "Something broken, Washroom 1",
      })
    ).toBeInTheDocument();
    expect(done).toHaveTextContent("Reported yesterday 9:12 am, 1 photo");
    expect(done).toHaveTextContent("Sorted today 8:00 am");
    // Nobody is named until the server says who has it.
    expect(screen.queryByText(RE_WITH)).toBeNull();
  });

  it("says who has it and since when, also when the server gives no name", async () => {
    const taken = { ...report, handledSince: "2026-12-10T13:46:00Z" };
    routeFetch({
      [LIST]: () =>
        json(200, [
          { ...taken, handledBy: "Example Supervisor" },
          { ...taken, id: sorted.id, handledBy: null },
        ]),
    });
    render(<MyReports now={NOW} session={session()} />);
    expect(
      await screen.findByText("With Example Supervisor, since today 9:46 am")
    ).toBeInTheDocument();
    expect(
      screen.getByText("With your supervisor, since today 9:46 am")
    ).toBeInTheDocument();
  });

  it("shows when a report was made, and who sorted it", async () => {
    routeFetch({
      [LIST]: () =>
        json(200, [
          {
            ...sorted,
            resolvedBy: "Example Supervisor",
            scannedAt: "2026-12-09T12:00:00Z",
          },
        ]),
    });
    render(<MyReports now={NOW} session={session()} />);
    const row = await screen.findByRole("listitem");
    expect(row).toHaveTextContent("Reported yesterday 8:00 am");
    expect(row).toHaveTextContent("Sorted today 8:00 am by Example Supervisor");
  });

  it("shows no note, even if an older server still sends one", async () => {
    routeFetch({
      [LIST]: () =>
        json(200, [{ ...sorted, resolutionNote: "For supervisors only" }]),
    });
    render(<MyReports now={NOW} session={session()} />);
    const row = await screen.findByRole("listitem");
    expect(row).toHaveTextContent("Sorted today 8:00 am");
    expect(row).not.toHaveTextContent("For supervisors only");
  });

  it("says plainly when there are none", async () => {
    routeFetch({ [LIST]: () => json(200, []) });
    render(<MyReports session={session()} />);
    expect(await screen.findByText(RE_NONE)).toBeInTheDocument();
  });

  it("shows a failure with Try again, never sample data", async () => {
    let calls = 0;
    routeFetch({
      [LIST]: () => {
        calls += 1;
        return calls === 1 ? json(500, { detail: "x" }) : json(200, [report]);
      },
    });
    render(<MyReports now={NOW} session={session()} />);
    expect(await screen.findByText(RE_WRONG)).toBeInTheDocument();
    expect(screen.queryByText(RE_NONE)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Water on the floor")).toBeInTheDocument();
    expect(screen.queryByText(RE_TRY)).toBeNull();
    expect(screen.queryByText(RE_OFFLINE)).toBeNull();
  });

  it("treats an answer that fails the schema as a failure", async () => {
    routeFetch({ [LIST]: () => json(200, [{ id: 1 }]) });
    render(<MyReports session={session()} />);
    expect(await screen.findByText(RE_WRONG)).toBeInTheDocument();
  });

  it("keeps the list it had when there is no signal", async () => {
    routeFetch({
      [LIST]: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    render(<MyReports known={[view]} now={NOW} session={session()} />);
    expect(await screen.findByText(RE_OFFLINE)).toBeInTheDocument();
    expect(screen.getByText("Water on the floor")).toBeInTheDocument();
  });
});
