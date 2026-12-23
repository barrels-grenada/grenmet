import type { OfficeRunView, RunBoard } from "@barrelsgd/api-client";
import {
  configureApiClient,
  transportListRunBoardQueryKey,
} from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { renderToString } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/bus",
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));

import { BusRunBoard } from "./run-board";
import { BusRunDetail } from "./run-detail";
import {
  at,
  board,
  DARIO,
  DAY,
  KEISHA,
  lateRun,
  run,
  underWayRun,
} from "./run-fixtures";

const BASE = "http://localhost";
const RUNS = `${BASE}/api/v1/transport/admin/runs`;
const NOW = Date.parse(at("04:24"));
const CHANGE_DRIVER = /^Change driver or bus/u;
const NEXT_DAY = /^Wednesday 13 January\./u;
const REFRESHES = /Refreshes every/u;
const OLD_AGE = /17 minutes ago/u;
const NOT_REFRESHED = /could not be refreshed/u;
const DARIO_PENN = /Dario Penn/u;
const QUIET = /Quiet for/u;
const CHANGED_TO = /It is now Keisha Rowe, Bus 1\./u;

let answer: RunBoard;
let askedDays: (string | null)[];
let keys: string[];
let sent: unknown;

const server = setupServer(
  http.get(RUNS, ({ request }) => {
    askedDays.push(new URL(request.url).searchParams.get("day"));
    return HttpResponse.json(answer);
  }),
  http.get(`${BASE}/api/v1/auth/access/me`, () =>
    HttpResponse.json({
      all_scope_permission_keys: keys,
      is_superuser: false,
      permission_keys: keys,
    })
  ),
  http.put(
    `${BASE}/api/v1/transport/admin/run-drivers`,
    async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json(
        lateRun({ busLabel: "Bus 7", driverName: "Keisha Rowe" })
      );
    }
  )
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  // Only the clock and the refresh timer are faked; requests stay real. The
  // library's waitFor then sees changes of the page only, vi.waitFor also others.
  vi.useFakeTimers({
    now: NOW,
    toFake: ["Date", "setInterval", "clearInterval"],
  });
  askedDays = [];
  keys = ["transport.view", "transport.dispatch.manage"];
  sent = undefined;
});
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});
afterAll(() => server.close());

function withClient(children: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

async function showBoard(runs: OfficeRunView[], day: string | null = null) {
  answer = board(runs, day ?? DAY);
  withClient(
    <BusRunBoard day={day} first={{ board: answer, checkedAt: NOW }} />
  );
  await vi.waitFor(() => expect(askedDays).toHaveLength(1));
}

async function showRun(item: OfficeRunView, others: OfficeRunView[] = []) {
  answer = board([item, ...others], item.serviceDate);
  withClient(
    <BusRunDetail
      day={item.serviceDate}
      first={{ board: answer, checkedAt: NOW }}
      tripId={item.tripId}
    />
  );
  await vi.waitFor(() => expect(askedDays).toHaveLength(1));
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const failRefresh = (status = 503) =>
  server.use(
    http.get(RUNS, () => HttpResponse.json({ detail: "down" }, { status }))
  );

describe("the board of today", () => {
  it("starts with the run that needs a call, then missed, under way, later, ended", async () => {
    await showBoard([
      run({
        endedAt: at("03:58"),
        standing: "ended",
        startedAt: at("02:55"),
        status: "ended",
      }),
      run({ departsAt: at("06:00") }),
      underWayRun(),
      run({ departsAt: at("03:20"), standing: "missed" }),
      lateRun(),
    ]);
    const headings = screen
      .getAllByRole("heading", { level: 2 })
      .map((item) => item.textContent);
    expect(headings).toEqual([
      "4:10\u00a0am, Route 2, North coast, to the airport",
      "Missed, 1",
      "Under way, 1",
      "Later, 1",
      "Ended, 1",
    ]);
    const call = screen.getByRole("region", { name: "Needs a call now" });
    expect(call).toHaveTextContent(
      "14 minutes past its time. Dario Penn, Bus 4. First stop Fern Valley."
    );
    expect(within(call).getByText("Not started")).toBeVisible();
    expect(screen.queryByText("No calls needed")).not.toBeInTheDocument();
  });

  it("shows the last stop with its time and only the number of check-ins", async () => {
    await showBoard([underWayRun()]);
    expect(screen.getByText("Upper Field 4:19 am, 4 min late.")).toBeVisible();
    expect(screen.getByText("12 checked in")).toBeVisible();
    expect(screen.getByText("2 of 4 stops marked.")).toBeInTheDocument();
  });

  it("says that it is quiet and what comes next", async () => {
    await showBoard([underWayRun(), run({ departsAt: at("11:40") })]);
    expect(
      screen.getByText("1 under way, 0 ended. The next one leaves at 11:40 am.")
    ).toBeVisible();
  });

  it("names a missing driver and a time that is not confirmed", async () => {
    await showBoard([
      lateRun({
        busLabel: null,
        driverName: null,
        driverUserId: null,
        timetableStatus: "awaiting_confirmation",
      }),
    ]);
    expect(screen.getByText("No driver set")).toBeVisible();
    expect(screen.getByText("Time not confirmed")).toBeVisible();
    expect(
      screen.getByText(
        "Its planned time is not confirmed, so it may leave at another time."
      )
    ).toBeVisible();
  });

  it("keeps 40 runs short and opens the rest on request", async () => {
    await showBoard(
      Array.from({ length: 40 }, (_, index) =>
        run({
          departsAt: at(`${String(6 + (index % 17)).padStart(2, "0")}:30`),
        })
      )
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("40 without a driver")).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "Show all 40 later runs" })
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(40);
  });

  it("explains a day without buses", async () => {
    await showBoard([]);
    expect(
      screen.getByRole("heading", { name: "No buses on Tuesday 12 January" })
    ).toBeVisible();
  });

  it("moves to the next day when it is left open over midnight", async () => {
    await showBoard([underWayRun()]);
    expect(askedDays).toEqual([null]);
    answer = board([run({ serviceDate: "2027-01-13" })], "2027-01-13");
    await pass(30_000);
    expect(await screen.findByText(NEXT_DAY)).toBeVisible();
  });
});

describe("the server's first answer", () => {
  const page = (
    client: QueryClient,
    first: OfficeRunView[],
    checkedAt = NOW
  ) => (
    <QueryClientProvider client={client}>
      <BusRunBoard day={null} first={{ board: board(first), checkedAt }} />
    </QueryClientProvider>
  );

  it("never enters the cache that all visitors of the server share", () => {
    const shared = new QueryClient();
    renderToString(page(shared, [lateRun()]));
    expect(
      shared.getQueryData(transportListRunBoardQueryKey())
    ).toBeUndefined();
    const next = renderToString(page(shared, [underWayRun()]));
    expect(next).toContain("Keisha Rowe");
    expect(next).not.toContain("Dario Penn");
  });

  it("wins over an older board left from an earlier visit", async () => {
    const client = new QueryClient();
    client.setQueryData(transportListRunBoardQueryKey(), board([lateRun()]), {
      updatedAt: NOW - 240_000,
    });
    answer = board([underWayRun()]);
    render(page(client, [underWayRun()]));
    expect(screen.queryByText(DARIO_PENN)).not.toBeInTheDocument();
    expect(screen.getByText("Keisha Rowe")).toBeVisible();
    await vi.waitFor(() => expect(askedDays).toHaveLength(1));
  });
});

describe("a board that is not refreshed", () => {
  it("says so at the first failed refresh and keeps the runs", async () => {
    await showBoard([lateRun()]);
    failRefresh();
    await pass(30_000);
    expect(
      await screen.findByText(
        "This board could not be refreshed. It is from 4:24 am."
      )
    ).toBeVisible();
    expect(screen.queryByText(REFRESHES)).not.toBeInTheDocument();
    // Half a minute is still news: the call stays a call.
    expect(screen.getByText("Not started")).toBeVisible();
  });

  it("tells an old board in the past tense, and recovers", async () => {
    await showBoard([lateRun()]);
    failRefresh();
    // A few seconds more: the first answer came shortly after the page.
    await pass(17 * 60_000 + 10_000);
    expect(await screen.findByText("Was not started")).toBeVisible();
    expect(screen.getByText(OLD_AGE)).toBeVisible();
    expect(screen.queryByText("Not started")).not.toBeInTheDocument();

    server.resetHandlers();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Not started")).toBeVisible();
    expect(screen.queryByText(NOT_REFRESHED)).not.toBeInTheDocument();
  });

  it("closes the board when the right to read it is gone", async () => {
    await showBoard([lateRun()]);
    failRefresh(403);
    await pass(30_000);
    expect(await screen.findByText("Bus portal access needed")).toBeVisible();
    expect(screen.queryByText(DARIO_PENN)).not.toBeInTheDocument();
  });
});

describe("another day", () => {
  it("asks for that day and shows every run of it", async () => {
    const later = Array.from({ length: 5 }, () =>
      run({ departsAt: at("06:00", "2027-01-14"), serviceDate: "2027-01-14" })
    );
    await showBoard(later, "2027-01-14");
    expect(askedDays).toEqual(["2027-01-14"]);
    expect(screen.getByRole("heading", { name: "Planned, 5" })).toBeVisible();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute(
      "href",
      "/bus"
    );
    expect(
      screen.getByRole("link", { name: "Day after, Friday 15 January" })
    ).toHaveAttribute("href", "/bus?day=2027-01-15");
  });

  it("does not call a run of a past day under way", async () => {
    await showBoard([underWayRun({ serviceDate: "2027-01-10" })], "2027-01-10");
    expect(screen.getByRole("heading", { name: "Not ended, 1" })).toBeVisible();
    expect(screen.queryByText(QUIET)).not.toBeInTheDocument();
  });
});

describe("one run", () => {
  it("lists the stops with planned and marked times", async () => {
    await showRun(underWayRun());
    const items = within(
      screen.getByRole("region", { name: "Stops, 4" })
    ).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Harbour GatePlanned 3:50\u00a0amMarked 3:51\u00a0am1 min late",
      "Saltbox BridgePlanned 4:00\u00a0amNot marked",
      "Upper FieldPlanned 4:15\u00a0amMarked 4:19\u00a0am4 min late",
      "AirportPlanned 4:50\u00a0amStill to come",
    ]);
    expect(screen.getByText("12 people checked in.")).toBeVisible();
  });

  it("explains a run that left the board", async () => {
    answer = board([]);
    withClient(
      <BusRunDetail
        day={DAY}
        first={{ board: answer, checkedAt: NOW }}
        tripId={9}
      />
    );
    expect(
      screen.getByRole("heading", {
        name: "This run is not on the board of Tuesday 12 January",
      })
    ).toBeVisible();
    await vi.waitFor(() => expect(askedDays).toEqual([DAY]));
  });

  it("shows no action to somebody who may only look", async () => {
    keys = ["transport.view"];
    await showRun(lateRun(), [underWayRun()]);
    // Another answer after the rights have come: still nothing to press.
    await pass(30_000);
    await vi.waitFor(() => expect(askedDays.length).toBeGreaterThan(1));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers no button while there is no driver to choose", async () => {
    await showRun(run());
    expect(
      await screen.findByText("There is no list of drivers to choose from yet.")
    ).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("sets a driver and a bus and asks for the board again", async () => {
    const late = lateRun();
    await showRun(late, [underWayRun()]);
    fireEvent.click(await screen.findByRole("button", { name: CHANGE_DRIVER }));
    const dialog = await screen.findByRole("dialog");
    const driver = within(dialog).getByLabelText("Driver");
    expect(driver).toHaveValue(DARIO);
    fireEvent.change(driver, { target: { value: KEISHA } });
    expect(
      within(dialog).getByText("Also drives the 3:50 am, Route 5.")
    ).toBeVisible();
    fireEvent.change(within(dialog).getByLabelText("Bus (optional)"), {
      target: { value: "  Bus 7 " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(askedDays.length).toBeGreaterThan(1));
    expect(sent).toEqual({
      busLabel: "Bus 7",
      driverUserId: KEISHA,
      serviceDate: DAY,
      tripId: late.tripId,
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
  });

  it("keeps the form and says why when the driver is refused", async () => {
    server.use(
      http.put(`${BASE}/api/v1/transport/admin/run-drivers`, () =>
        HttpResponse.json({ detail: "This run has ended" }, { status: 409 })
      )
    );
    await showRun(lateRun());
    fireEvent.click(await screen.findByRole("button", { name: CHANGE_DRIVER }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This run has ended"
    );
  });

  it("warns when somebody else changed the driver behind the open form", async () => {
    const late = lateRun();
    await showRun(late);
    fireEvent.click(await screen.findByRole("button", { name: CHANGE_DRIVER }));
    await screen.findByRole("dialog");
    answer = board([
      {
        ...late,
        busLabel: "Bus 1",
        driverName: "Keisha Rowe",
        driverUserId: KEISHA,
      },
    ]);
    await pass(30_000);
    expect(await screen.findByText(CHANGED_TO)).toBeVisible();
    expect(screen.getByLabelText("Bus (optional)")).toHaveValue("Bus 4");
  });
});
