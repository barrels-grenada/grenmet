import { configureApiClient } from "@barrelsgd/api-client";
import { NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { queryClient as appClient } from "@/lib/query-client";
import { TafDesk } from "./taf-desk";

const RE_ROW = /TAF TGPY/u;
const RE_AMENDMENT = /AMD TGPY/u;
const RE_MORE = /More TAFs exist/u;
const RE_DENIED = /TAF access needed/u;
const PLAIN = "Write as plain text";
const RE_GONE = /TAF TGPY Cancelled/u;
const RE_NOTHING_SENT = /Nothing was sent/u;
const RE_TAKEN_IN =
  /Changes that were complete at 1037Z 23 Dec .* are now part of the base forecast\. A group that an FM ended is left out/u;
const RE_OVERTAKEN = /This amendment can no longer be issued/u;
const RE_ADVICE = /Findings are advice/u;
const RE_NO_FINDINGS = /Coding check: no findings/u;
const RE_NOT_AVAILABLE = /Coding check: not available/u;
const RE_NEXT = /Next routine TAF/u;
const RE_DIFFERS = /Differs from the report of/u;
const RE_REPORT = /METAR TGPY 171300Z/u;
const RE_NOT_FULLY = /Not fully compared with the report of/u;
const RE_LEFT_WIND = /Not compared: wind\b/u;
const RE_LEFT_TWO = /Not compared: visibility, weather/u;
const RE_AGREES = /The TAF agrees with this report/u;
const RE_METAR_NOW = /METAR TGPY 241500Z/u;
const RE_NO_REPORT = /No METAR or SPECI of the last 90 minutes/u;
const RE_NOT_AGAIN = /and not again since: a newer TAF may exist/u;
const RE_AGE = /min ago$/u;
const RE_MISSING = /^No current report: no METAR or SPECI/u;
const RE_SECOND = /another forecaster must check/u;
const RE_CHECKER = /someone else must issue/u;
const RE_CHANGED = /changed since you read it/u;
const RE_LATE = /Issuing now is late/u;
const RE_VALID_START = /00, 06, 12 or 18Z exactly/u;
const RE_ACCESS_FAILED = /could not check what you may do/u;
const RE_UNKNOWN = /cannot tell which TAF is in force/u;
const RE_NOT_READ = /could not be read again/u;
const RE_REASON = /Give the reason/u;
const RE_STATUS_DRAFT = /Draft, waiting for a check/u;
const RE_READING = /Reading the TAFs again before the/u;
const RE_SIGNAL_WENT = /Nothing was sent: the signal went away/u;
const RE_TOO_LONG = /Nothing was sent: reading the TAFs again took too long/u;

const BASE = "http://localhost";
const API = `${BASE}/api/v1/aviationmet/org`;
const ORG = {
  joined_at: "2026-01-01T00:00:00Z",
  membership_id: "m1",
  organisation: {
    id: "org1",
    kind: "client",
    name: "GMS",
    slug: "gms",
    status: "active",
  },
  role: "member",
  status: "active",
};

function taf(over: Record<string, unknown> = {}) {
  return {
    aerodrome: "TGPY",
    checked_at: null,
    checked_by: null,
    created_at: "2026-12-17T08:00:00Z",
    delta: null,
    drafted_by: "alice",
    findings: [],
    forecast: null,
    id: "t1",
    issued_at: null,
    issued_by: null,
    lead_time_minutes: null,
    message_type: "TAF",
    place: null,
    reason: null,
    report_check: null,
    revision: 4,
    status: "draft",
    supersedes_id: null,
    text: "TAF TGPY 171200Z 1712/1812 09012KT 9999 SCT020=",
    valid_from: "2099-12-17T12:00:00Z",
    valid_to: "2099-12-18T12:00:00Z",
    ...over,
  };
}

function page(data: unknown[]) {
  return { count: data.length, data, page: 1, size: 50, total_pages: 1 };
}

const ALL_KEYS = [
  "aviationmet.tafs.read",
  "aviationmet.tafs.write",
  "aviationmet.tafs.check",
  "aviationmet.tafs.issue",
  "aviationmet.tafs.amend",
  "aviationmet.tafs.cancel",
];
/** The next routine window from the real clock, so the form's 24 h rule holds. */
function routineWindow() {
  const start = new Date();
  start.setUTCMinutes(0, 0, 0);
  do {
    start.setUTCHours(start.getUTCHours() + 1);
  } while (
    start.getUTCHours() % 6 !== 0 ||
    start.getTime() - Date.now() < 3_600_000
  );
  const end = new Date(start.getTime() + 24 * 3_600_000);
  return {
    from: start.toISOString(),
    fromInput: start.toISOString().slice(0, 16),
    to: end.toISOString(),
    toInput: end.toISOString().slice(0, 16),
  };
}

const NO_WEATHER = {
  aerodrome: "TGPY",
  metar: null,
  summary: null,
  summary_status: "off",
  taf: null,
};
let weather: Record<string, unknown> = NO_WEATHER;
/** How far the server's clock is ahead of this computer's, in milliseconds. */
let serverAhead = 0;
let me = "bob";
let orgs: unknown[] = [ORG];
let askedFor: (string | null)[] = [];
let newest = Number.POSITIVE_INFINITY;
let keys = ALL_KEYS;
let rows: Record<string, unknown>[] = [];
let posts: { body: unknown; url: string }[] = [];
let reads: { background: boolean; path: string }[] = [];

/** What the page reads, and whether it says that nobody asked for it. */
function noteRead(request: Request) {
  const { pathname } = new URL(request.url);
  reads.push({
    background: request.headers.get("x-background-request") === "1",
    path: pathname.replace("/api/v1/aviationmet/org/", ""),
  });
}

const server = setupServer(
  http.get(
    `${BASE}/api/v1/aviationmet/public/aerodrome-weather`,
    ({ request }) => {
      noteRead(request);
      return HttpResponse.json({
        as_of: new Date(Date.now() + serverAhead).toISOString(),
        ...weather,
      });
    }
  ),
  http.get(`${BASE}/api/v1/aviationmet/org/access/me`, () =>
    HttpResponse.json({ permission_keys: keys })
  ),
  http.get(`${BASE}/api/v1/organisations/mine`, () => HttpResponse.json(orgs)),
  http.get(`${BASE}/api/v1/auth/users/me`, () =>
    HttpResponse.json({
      email: "b@example.test",
      id: me,
      is_superuser: false,
      permission_keys: [],
      username: "bob",
    })
  ),
  http.get(`${API}/tafs/next-window`, ({ request }) => {
    noteRead(request);
    const w = routineWindow();
    return HttpResponse.json({
      issue_at: new Date(Date.parse(w.from) - 7_200_000).toISOString(),
      valid_from: w.from,
      valid_to: w.to,
    });
  }),
  http.get(`${API}/tafs`, ({ request }) => {
    noteRead(request);
    const asked = new URL(request.url).searchParams;
    const status = asked.get("status");
    askedFor.push(request.headers.get("x-barrels-organisation"));
    const found = rows.filter(
      (r) =>
        (!status || r.status === status) &&
        // An API of before the release does not know the word and sends all.
        (asked.get("current") !== "true" ||
          r.place === undefined ||
          (r.place !== null && r.place !== "replaced"))
    );
    return HttpResponse.json({
      ...page(found.slice(0, newest)),
      count: found.length,
    });
  }),
  http.get(`${API}/tafs/:id`, ({ params, request }) => {
    noteRead(request);
    const row = rows.find((r) => r.id === params.id);
    return row
      ? HttpResponse.json(row)
      : HttpResponse.json({ detail: "gone" }, { status: 404 });
  })
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  keys = ALL_KEYS;
  weather = NO_WEATHER;
  serverAhead = 0;
  me = "bob";
  orgs = [ORG];
  askedFor = [];
  newest = Number.POSITIVE_INFINITY;
  rows = [];
  posts = [];
  reads = [];
});
afterAll(() => server.close());

function record(path: string, reply: () => Response) {
  return http.post(`${API}/tafs/${path}`, async ({ request }) => {
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    posts.push({ body, url: new URL(request.url).pathname });
    return reply();
  });
}

function testClient() {
  // An answer is kept for a minute, as in the app (lib/query-client.ts).
  return new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false, staleTime: 60_000 },
    },
  });
}

function renderDesk(client = testClient()) {
  return render(
    <QueryClientProvider client={client}>
      <TafDesk />
    </QueryClientProvider>
  );
}

async function openRow(label: RegExp | string) {
  const button = await screen.findByRole("button", { name: label });
  fireEvent.click(button);
}

describe("TafDesk states", () => {
  it("shows the next routine window and the empty states", async () => {
    renderDesk();
    expect(await screen.findByText("No TAFs in force")).toBeTruthy();
    expect(screen.getByText("No drafts waiting")).toBeTruthy();
    expect(screen.getByText(RE_NEXT)).toBeTruthy();
  });

  it("is titled TAF and links to the plain-text composer", async () => {
    renderDesk();
    await screen.findByText("No TAFs in force");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("TAF");
    expect(screen.getByRole("link", { name: PLAIN }).getAttribute("href")).toBe(
      "/wxproducts/aviation?kind=TAF"
    );
  });

  it("offers plain text to a person who is in no organisation", async () => {
    orgs = [];
    renderDesk();
    await screen.findByRole("alert");
    expect(screen.getByRole("link", { name: PLAIN })).toBeTruthy();
  });

  it("explains a 403 in words", async () => {
    server.use(
      http.get(`${API}/tafs`, () =>
        HttpResponse.json({ detail: "no" }, { status: 403 })
      )
    );
    renderDesk();
    expect(await screen.findByText(RE_DENIED)).toBeTruthy();
    // Once, as the way forward.
    expect(screen.getAllByRole("link", { name: PLAIN })).toHaveLength(1);
  });

  it("hides Draft without the write key, and says when access cannot be read", async () => {
    keys = ["aviationmet.tafs.read"];
    renderDesk();
    await screen.findByText("No TAFs in force");
    expect(screen.queryByRole("button", { name: "Draft a TAF" })).toBeNull();
    cleanup();
    server.use(
      http.get(`${BASE}/api/v1/aviationmet/org/access/me`, () =>
        HttpResponse.json({ detail: "x" }, { status: 500 })
      )
    );
    renderDesk();
    expect(await screen.findByText(RE_ACCESS_FAILED)).toBeTruthy();
  });
});

describe("TafDesk what stands beside the form", () => {
  const minutes = (count: number) =>
    new Date(Date.now() + count * 60_000).toISOString();

  it("shows the report with its age and the TAF in force, and fills in nothing", async () => {
    weather = {
      ...NO_WEATHER,
      metar: {
        reported_at: minutes(-25.5),
        text: "METAR TGPY 241500Z 09012KT 9999 SCT020 29/23 Q1014=",
        valid_until: minutes(64.5),
      },
    };
    rows = [
      taf({ place: "in_force", status: "issued", text: "TAF TGPY NOW=" }),
      taf({ id: "t2", text: "TAF TGPY DRAFT=" }),
    ];
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    const beside = within(
      await screen.findByRole("region", { name: "Now at the aerodrome" })
    );
    expect(await beside.findByText("25 min ago")).toBeVisible();
    expect(beside.getByText(RE_METAR_NOW)).toBeVisible();
    expect(beside.getByText("TAF TGPY NOW=")).toBeVisible();
    expect(
      reads.filter(({ path }) => path.endsWith("aerodrome-weather"))
    ).toEqual([
      {
        background: true,
        path: "/api/v1/aviationmet/public/aerodrome-weather",
      },
    ]);
    expect(beside.queryByText("TAF TGPY DRAFT=")).toBeNull();
    for (const box of screen.getAllByLabelText("Wind speed (kt)")) {
      expect(box).toHaveValue("");
    }
  });

  it("counts the age from the server's time, not from a slow clock here", async () => {
    serverAhead = 40 * 60_000;
    const text = "METAR TGPY 241500Z 09012KT 9999 SCT020 29/23 Q1014=";
    weather = {
      ...NO_WEATHER,
      metar: { reported_at: minutes(-20.5), text, valid_until: minutes(69.5) },
    };
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    expect(await screen.findByText("1 h 0 min ago")).toBeVisible();
  });

  it("shows no age when the answer has no server time", async () => {
    weather = {
      ...NO_WEATHER,
      as_of: undefined,
      metar: {
        reported_at: minutes(-20),
        text: "METAR TGPY 241500Z 09012KT 9999 SCT020 29/23 Q1014=",
        valid_until: minutes(70),
      },
    };
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    expect(await screen.findByText(RE_METAR_NOW)).toBeVisible();
    expect(screen.queryByText(RE_AGE)).toBeNull();
  });

  it("keeps the current report when the next answer could not read the store", async () => {
    const client = testClient();
    weather = {
      ...NO_WEATHER,
      metar: {
        reported_at: minutes(-25.5),
        text: "METAR TGPY 241500Z 09012KT 9999 SCT020 29/23 Q1014=",
        valid_until: minutes(64.5),
      },
    };
    renderDesk(client);
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    expect(await screen.findByText(RE_METAR_NOW)).toBeVisible();
    weather = { ...NO_WEATHER, metar_readable: false };
    await act(() => client.refetchQueries());
    expect(
      await screen.findByText("We could not look for a newer report just now.")
    ).toBeVisible();
    expect(screen.getByText(RE_METAR_NOW)).toBeVisible();
    expect(screen.getByText("25 min ago")).toBeVisible();
  });

  it("says that an answer about the TAF in force may be old, as soon as it cannot be read", async () => {
    const client = testClient();
    renderDesk(client);
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    expect(await screen.findByText("No TAF in force for TGPY.")).toBeVisible();
    act(() => onlineManager.setOnline(false));
    void client.refetchQueries();
    expect(
      await screen.findByText("When last read: no TAF in force for TGPY.")
    ).toBeVisible();
    expect(screen.getByText(RE_NOT_AGAIN)).toBeVisible();
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByText("No TAF in force for TGPY.")).toBeVisible();
    expect(screen.queryByText(RE_NOT_AGAIN)).toBeNull();
  });

  it("does not call a report missing when the store could not be read", async () => {
    weather = { ...NO_WEATHER, metar_readable: false };
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    expect(
      await screen.findByText("The latest report could not be read just now.")
    ).toBeVisible();
    expect(screen.queryByText(RE_MISSING)).toBeNull();
  });

  it("does not show a report that is no longer current", async () => {
    weather = {
      ...NO_WEATHER,
      metar: {
        reported_at: minutes(-91),
        text: "METAR TGPY 241500Z 09012KT 9999 SCT020 29/23 Q1014=",
        valid_until: minutes(-1),
      },
    };
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    expect(await screen.findByText(RE_MISSING)).toBeVisible();
    expect(screen.getByText("1 h 31 min ago")).toBeVisible();
    expect(screen.queryByText(RE_METAR_NOW)).toBeNull();
    expect(screen.getByText("No TAF in force for TGPY.")).toBeVisible();
  });

  it.each([
    [-185, "3 h 5 min ago"],
    [null, "When the last one was observed is not known."],
  ])("warns that no report is there, and since when: %s", async (at, words) => {
    weather = { ...NO_WEATHER, last_metar_at: at && minutes(at) };
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    expect(await screen.findByText(RE_MISSING)).toHaveAttribute(
      "role",
      "alert"
    );
    expect(screen.getByText(words)).toBeVisible();
  });

  it("says when the report cannot be read, and shows none of TGPY for another aerodrome", async () => {
    server.use(
      http.get(`${BASE}/api/v1/aviationmet/public/aerodrome-weather`, () =>
        HttpResponse.json({ detail: "x" }, { status: 500 })
      )
    );
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    expect(
      await screen.findByText("The latest report could not be read just now.")
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("Aerodrome (ICAO)"), {
      target: { value: "TGPZ" },
    });
    expect(screen.getByText("Reports are shown for TGPY only.")).toBeVisible();
    expect(screen.getByText("No TAF in force for TGPZ.")).toBeVisible();
  });
});

describe("TafDesk check and issue", () => {
  it("the drafter cannot check their own TAF", async () => {
    me = "alice";
    rows = [taf()];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText(RE_SECOND)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Check" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("shows the coding findings of a draft, and they do not stop the check", async () => {
    rows = [
      taf({
        findings: [
          {
            code: "gust",
            group: "09012G15KT",
            message: "Gusts are reported only from 10 KT above the mean.",
            rule: "ICAO Annex 3 App. 5",
            severity: "error",
          },
        ],
      }),
    ];
    renderDesk();
    await openRow(RE_ROW);
    const list = await screen.findByRole("list", { name: "Coding findings" });
    expect(list.textContent).toContain("09012G15KT");
    expect(list.textContent).toContain("Gusts are reported only");
    expect(screen.getByText(RE_ADVICE)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Check" }) as HTMLButtonElement)
        .disabled
    ).toBe(false);
  });

  it("says when a draft has no findings, and shows none once issued", async () => {
    rows = [taf()];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText(RE_NO_FINDINGS)).toBeTruthy();
    cleanup();
    rows = [taf({ issued_at: "2026-12-17T10:00:00Z", status: "issued" })];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText("Timeline")).toBeTruthy();
    expect(screen.queryByText(RE_NO_FINDINGS)).toBeNull();
  });

  it("still opens and checks a draft when the API sends no findings", async () => {
    // Undefined is left out of the JSON answer.
    rows = [taf({ findings: undefined })];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText(RE_NOT_AVAILABLE)).toBeTruthy();
    expect(screen.queryByText(RE_NO_FINDINGS)).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Check" }) as HTMLButtonElement)
        .disabled
    ).toBe(false);
  });

  const issuedTaf = (report_check: unknown) =>
    taf({
      issued_at: "2026-12-17T10:00:00Z",
      place: "in_force",
      report_check,
      status: "issued",
    });

  it("shows where the TAF in force differs from the latest report", async () => {
    rows = [
      issuedTaf({
        differences: [
          {
            element: "visibility",
            forecast: "10 km or more",
            observed: "3000 m",
          },
          {
            element: "cloud",
            forecast: "no BKN or OVC",
            observed: "BKN or OVC at 900 ft",
          },
        ],
        not_compared: ["wind"],
        observed_at: "2026-12-17T13:00:00Z",
        report: "METAR TGPY 171300Z 09012KT 3000 SHRA BKN009 24/23 Q1013=",
      }),
    ];
    renderDesk();
    const line = await screen.findByText(RE_DIFFERS);
    expect(line.textContent).toContain("visibility, cloud");
    await openRow(RE_ROW);
    const list = await screen.findByRole("list", {
      name: "Differences from the latest report",
    });
    expect(list.textContent).toContain(
      "Visibility: forecast 10 km or more, observed 3000 m"
    );
    expect(list.textContent).toContain("observed BKN or OVC at 900 ft");
    expect(screen.getByText(RE_REPORT)).toBeTruthy();
    expect(screen.getByText(RE_LEFT_WIND)).toBeTruthy();
  });

  it.each([
    [["visibility", "weather"], "What could be compared agrees.", true],
    [
      ["wind", "visibility", "weather", "cloud"],
      "This report could not be compared with the TAF.",
      false,
    ],
  ])(
    "does not say that the TAF agrees when %j was not compared",
    async (not_compared, words, named) => {
      rows = [
        issuedTaf({
          differences: [],
          not_compared,
          observed_at: "2026-12-17T13:00:00Z",
          report: "METAR TGPY 171300Z 09012KT //// // FEW018 28/24 Q1013=",
        }),
      ];
      renderDesk();
      expect(await screen.findByText(RE_NOT_FULLY)).toBeTruthy();
      await openRow(RE_ROW);
      expect(await screen.findByText(words)).toBeTruthy();
      expect(screen.queryByText(RE_AGREES)).toBeNull();
      expect(screen.queryByText(RE_LEFT_TWO) !== null).toBe(named);
    }
  );

  it("says when the TAF agrees, when no report exists, and nothing for other TAFs", async () => {
    const report = "METAR TGPY 171300Z 09012KT 9999 FEW018 28/24 Q1013=";
    rows = [
      issuedTaf({
        differences: [],
        not_compared: [],
        observed_at: "2026-12-17T13:00:00Z",
        report,
      }),
    ];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText(RE_AGREES)).toBeTruthy();
    expect(screen.queryByText(RE_DIFFERS)).toBeNull();
    expect(screen.queryByText(RE_NOT_FULLY)).toBeNull();
    cleanup();
    rows = [
      issuedTaf({
        differences: [],
        not_compared: [],
        observed_at: null,
        report: null,
      }),
    ];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText(RE_NO_REPORT)).toBeTruthy();
    cleanup();
    rows = [issuedTaf(null)];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText("Timeline")).toBeTruthy();
    expect(screen.queryByText("Against the latest report")).toBeNull();
    cleanup();
    // It was in force when it was read, and the lists say since that it is not.
    const check = {
      differences: [],
      not_compared: [],
      observed_at: null,
      report: null,
    };
    rows = [{ ...issuedTaf(check), place: "replaced" }];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText("Timeline")).toBeTruthy();
    expect(screen.queryByText("Against the latest report")).toBeNull();
  });

  it("another forecaster checks, sending the revision they read", async () => {
    rows = [taf()];
    server.use(
      record("t1/check", () => HttpResponse.json(taf({ status: "checked" })))
    );
    renderDesk();
    await openRow(RE_ROW);
    expect(
      await screen.findByText(RE_STATUS_DRAFT, { selector: "p" })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({ revision: 4 });
  });

  it("the checker cannot issue; a third person can, and sees the lead time", async () => {
    rows = [taf({ checked_by: "bob", status: "checked" })];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText(RE_CHECKER)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Issue" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    cleanup();
    me = "carol";
    server.use(
      record("t1/issue", () => HttpResponse.json(taf({ status: "issued" })))
    );
    renderDesk();
    await openRow(RE_ROW);
    const issue = await screen.findByRole("button", { name: "Issue" });
    await waitFor(() =>
      expect((issue as HTMLButtonElement).disabled).toBe(false)
    );
    fireEvent.click(issue);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.url).toBe("/api/v1/aviationmet/org/tafs/t1/issue");
  });

  it("warns that an issue after the validity start is late", async () => {
    me = "carol";
    rows = [
      taf({
        checked_by: "bob",
        status: "checked",
        valid_from: "2020-12-17T12:00:00Z",
        valid_to: "2099-12-18T12:00:00Z",
      }),
    ];
    renderDesk();
    await openRow(RE_ROW);
    expect(await screen.findByText(RE_LATE)).toBeTruthy();
  });

  it("hides Check and Issue without their keys", async () => {
    keys = ["aviationmet.tafs.read"];
    rows = [taf()];
    renderDesk();
    await openRow(RE_ROW);
    await screen.findByText(RE_STATUS_DRAFT, { selector: "p" });
    expect(screen.queryByRole("button", { name: "Check" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Issue" })).toBeNull();
  });

  it("explains a 409 and offers a reload", async () => {
    rows = [taf()];
    server.use(
      record("t1/check", () =>
        HttpResponse.json(
          { detail: "The draft changed since you read it" },
          { status: 409 }
        )
      )
    );
    renderDesk();
    await openRow(RE_ROW);
    fireEvent.click(await screen.findByRole("button", { name: "Check" }));
    expect(await screen.findByText(RE_CHANGED)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reload this TAF" })
    ).toBeTruthy();
  });
});

describe("TafDesk in force", () => {
  const hour = (h: number) =>
    new Date(Date.now() + h * 3_600_000).toISOString();
  const issued = (id: string, from: number, over = {}) =>
    taf({
      id,
      issued_at: hour(from - 2),
      place: "in_force",
      status: "issued",
      text: `TAF TGPY ${id}=`,
      valid_from: hour(from),
      valid_to: hour(from + 24),
      ...over,
    });
  const section = (name: string) =>
    within(screen.getByRole("region", { name }));

  it("shows one TAF in force for an aerodrome, and no action on a replaced one", async () => {
    rows = [
      issued("ahead", 3, { place: "next" }),
      issued("current", -3),
      issued("older", -9, { place: "replaced" }),
    ];
    renderDesk();
    await screen.findByRole("region", { name: "In force" });
    expect(section("In force").getAllByRole("listitem")).toHaveLength(1);
    expect(
      section("Issued, not yet valid").getAllByRole("listitem")
    ).toHaveLength(1);
    const old = section("Recent").getByRole("button");
    expect(old).toHaveTextContent("Replaced by a later TAF");
    fireEvent.click(old);
    expect(await screen.findByText("TAF TGPY older=")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Amend this TAF" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel TAF" })).toBeNull();
    fireEvent.click(section("In force").getByRole("button"));
    expect(await screen.findByText("TAF TGPY current=")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Amend this TAF" })
    ).toBeInTheDocument();
  });

  it("shows the TAF in force behind any number of newer ones", async () => {
    // Issued today from a draft of last week, so it is not among the newest.
    rows = [
      issued("newer", -9, { place: "replaced" }),
      issued("current", -3, { created_at: hour(-170) }),
    ];
    newest = 1;
    renderDesk();
    await screen.findByRole("region", { name: "In force" });
    fireEvent.click(section("In force").getByRole("button"));
    expect(await screen.findByText("TAF TGPY current=")).toBeInTheDocument();
    expect(section("In force").queryByText(RE_MORE)).toBeNull();
    expect(section("Recent").getByText(RE_MORE)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Amend this TAF" })
    ).toBeInTheDocument();
  });

  it("says when more TAFs are in force than it shows", async () => {
    rows = [issued("one", -3), issued("two", -3, { aerodrome: "TGPZ" })];
    newest = 1;
    renderDesk();
    await screen.findByRole("region", { name: "In force" });
    expect(section("In force").getByText(RE_MORE)).toBeInTheDocument();
  });

  it("calls no TAF in force while the API does not say it", async () => {
    // Undefined is left out of the JSON answer.
    rows = [issued("current", -3, { place: undefined })];
    renderDesk();
    expect(await screen.findByText(RE_UNKNOWN)).toBeInTheDocument();
    expect(section("In force").getByText("Not known right now")).toBeVisible();
    fireEvent.click(section("Recent").getByRole("button"));
    expect(await screen.findByText("TAF TGPY current=")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Amend this TAF" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel TAF" })).toBeNull();
  });

  it("reads again by itself, keeps no old answer and loses no typed text", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const wait = (seconds: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(seconds * 1000);
      });
    try {
      rows = [issued("ahead", 0, { place: "next" }), issued("current", -6)];
      renderDesk();
      await screen.findByRole("region", { name: "Issued, not yet valid" });
      fireEvent.click(section("In force").getByRole("button"));
      await screen.findByText("TAF TGPY current=");
      fireEvent.click(screen.getByRole("button", { name: "Draft a TAF" }));
      const aerodrome = await screen.findByLabelText("Aerodrome (ICAO)");
      fireEvent.change(aerodrome, { target: { value: "TGPZ" } });

      // The hour strikes, and nobody touches the page.
      rows = [issued("ahead", 0), issued("current", -6, { place: "replaced" })];
      await wait(30);
      await waitFor(() =>
        expect(
          screen.queryByRole("region", { name: "Issued, not yet valid" })
        ).toBeNull()
      );
      expect(section("In force").getAllByRole("listitem")).toHaveLength(1);
      expect(section("Recent").getByRole("button")).toHaveTextContent(
        "Replaced by a later TAF"
      );

      server.use(
        http.get(`${API}/tafs`, () => HttpResponse.json({}, { status: 500 }))
      );
      await wait(30);
      expect(await screen.findByText(RE_NOT_READ)).toBeInTheDocument();
      expect(section("In force").getAllByRole("listitem")).toHaveLength(1);
      await wait(120);
      expect(await screen.findByText(RE_UNKNOWN)).toBeInTheDocument();
      expect(section("In force").queryAllByRole("listitem")).toHaveLength(0);
      expect(screen.getByLabelText("Aerodrome (ICAO)")).toHaveValue("TGPZ");
      server.resetHandlers();
      fireEvent.click(screen.getByRole("button", { name: "Read again" }));
      await waitFor(() =>
        expect(section("In force").getAllByRole("listitem")).toHaveLength(1)
      );
      expect(screen.queryByText(RE_NOT_READ)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers to amend a cancelled TAF, or there would be none until the next one", async () => {
    rows = [
      issued("cnl", -3, {
        message_type: "CNL",
        place: null,
        supersedes_id: "gone",
      }),
      issued("gone", -3, { place: "cancelled", status: "cancelled" }),
      issued("older", -9, { place: "replaced" }),
    ];
    server.use(
      record("gone/amend", () =>
        HttpResponse.json(taf({ id: "older" }), { status: 201 })
      )
    );
    renderDesk();
    await screen.findByText("No TAFs in force");
    fireEvent.click(section("Recent").getByRole("button", { name: RE_GONE }));
    await screen.findByText("TAF TGPY gone=");
    expect(screen.queryByRole("button", { name: "Cancel TAF" })).toBeNull();
    fireEvent.change(await screen.findByLabelText("Amendment reason"), {
      target: { value: "Runway open" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Amend the cancelled TAF" })
    );
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.url).toContain("/tafs/gone/amend");
    // Without it the API refuses: the TAF may be cancelled while this page is open.
    expect(posts[0]?.body).toEqual({
      amends_cancelled: true,
      reason: "Runway open",
    });
  });

  it("sends nothing for a TAF that someone else replaced meanwhile", async () => {
    const amend = async () => {
      fireEvent.change(await screen.findByLabelText("Amendment reason"), {
        target: { value: "Wind changed" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Amend this TAF" }));
      return screen.findByText(RE_NOTHING_SENT);
    };
    const cancel = async () => {
      fireEvent.change(await screen.findByLabelText("Cancellation reason"), {
        target: { value: "Issued in error" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Cancel TAF" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Confirm cancel" })
      );
      return screen.findByText(RE_NOTHING_SENT);
    };
    server.use(
      record("mine/amend", () => HttpResponse.json(taf(), { status: 201 })),
      record("mine/cancel", () => HttpResponse.json(taf(), { status: 201 }))
    );
    for (const step of [amend, cancel]) {
      rows = [issued("mine", -9)];
      renderDesk();
      await screen.findByRole("region", { name: "In force" });
      fireEvent.click(section("In force").getByRole("button"));
      await screen.findByText("TAF TGPY mine=");
      rows = [issued("theirs", -3), issued("mine", -9, { place: "replaced" })];
      expect(await step()).toBeInTheDocument();
      expect(posts).toEqual([]);
      cleanup();
    }
  });

  it("sends nothing when the lists cannot be read again", async () => {
    rows = [issued("mine", -3)];
    server.use(
      record("mine/amend", () => HttpResponse.json(taf(), { status: 201 }))
    );
    renderDesk();
    await screen.findByRole("region", { name: "In force" });
    fireEvent.click(section("In force").getByRole("button"));
    fireEvent.change(await screen.findByLabelText("Amendment reason"), {
      target: { value: "Wind changed" },
    });
    server.use(
      http.get(`${API}/tafs`, () => HttpResponse.json({}, { status: 500 }))
    );
    fireEvent.click(screen.getByRole("button", { name: "Amend this TAF" }));
    expect(
      await screen.findByText(
        "Nothing was sent: the TAFs could not be read again."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Amend this TAF" })
    ).toBeEnabled();
    expect(posts).toEqual([]);
  });

  it("brings an opened TAF into view when it stands below the screen", async () => {
    // It scrolls once the TAF is there: before that the page is too short to do so.
    let shown = false;
    const scroll = vi.fn(() => {
      shown = screen.queryByText("TAF TGPY current=") !== null;
    });
    Element.prototype.scrollIntoView = scroll;
    const place = vi.spyOn(Element.prototype, "getBoundingClientRect");
    rows = [issued("current", -3)];
    try {
      place.mockReturnValue({ top: 1256 } as DOMRect);
      renderDesk();
      fireEvent.click(await screen.findByRole("button", { name: RE_ROW }));
      await screen.findByText("TAF TGPY current=");
      expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "start" });
      expect(shown).toBe(true);
      cleanup();
      scroll.mockClear();
      place.mockReturnValue({ top: 181 } as DOMRect);
      renderDesk();
      fireEvent.click(await screen.findByRole("button", { name: RE_ROW }));
      await screen.findByText("TAF TGPY current=");
      expect(scroll).not.toHaveBeenCalled();
    } finally {
      place.mockRestore();
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("opens in the GAA organisation for a person who belongs to several", async () => {
    const other = { ...ORG.organisation, id: "aa", name: "A club", slug: "a" };
    const gaa = { ...ORG.organisation, id: "gaa", name: "GAA", slug: "gaa" };
    orgs = [
      { ...ORG, organisation: other },
      { ...ORG, organisation: gaa },
    ];
    renderDesk();
    expect(await screen.findByLabelText("Organisation")).toHaveValue("gaa");
    expect(new Set(askedFor)).toEqual(new Set(["gaa"]));
  });

  it("asks everything anew for another organisation: rights, TAFs and next window", async () => {
    const gaa = { ...ORG.organisation, id: "gaa", name: "GAA", slug: "gaa" };
    const other = { ...ORG.organisation, id: "aa", name: "A club", slug: "a" };
    orgs = [
      { ...ORG, organisation: gaa },
      { ...ORG, organisation: other },
    ];
    const w = routineWindow();
    const of = (request: Request) =>
      request.headers.get("x-barrels-organisation");
    let broken = true;
    server.use(
      http.get(`${BASE}/api/v1/aviationmet/org/access/me`, ({ request }) => {
        if (of(request) === "gaa") {
          return HttpResponse.json({ permission_keys: ALL_KEYS });
        }
        return broken
          ? HttpResponse.json({}, { status: 500 })
          : HttpResponse.json({ permission_keys: ["aviationmet.tafs.read"] });
      }),
      http.get(`${API}/tafs`, ({ request }) =>
        HttpResponse.json(
          page([issued(`of-${of(request)}`, -3, { id: `of-${of(request)}` })])
        )
      ),
      http.get(`${API}/tafs/next-window`, ({ request }) =>
        HttpResponse.json({
          issue_at: of(request) === "gaa" ? w.from : "2099-01-01T04:00:00Z",
          valid_from: w.from,
          valid_to: w.to,
        })
      ),
      http.get(`${API}/tafs/:id`, ({ params }) =>
        HttpResponse.json(issued(String(params.id), -3))
      )
    );
    renderDesk();
    await screen.findByRole("button", { name: "Draft a TAF" });
    const first = (await screen.findByText(RE_NEXT)).textContent;
    const choose = (id: string) =>
      fireEvent.change(screen.getByLabelText("Organisation"), {
        target: { value: id },
      });
    choose("aa");
    // The rights of the first organisation are not those of the second.
    expect(await screen.findByText(RE_ACCESS_FAILED)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Draft a TAF" })).toBeNull();
    expect((await screen.findByText(RE_NEXT)).textContent).not.toBe(first);
    fireEvent.click(section("In force").getByRole("button"));
    expect(await screen.findByText("TAF TGPY of-aa=")).toBeInTheDocument();
    // Nor is the failure of the second one a failure of the first.
    choose("gaa");
    expect(
      await screen.findByRole("button", { name: "Draft a TAF" })
    ).toBeInTheDocument();
    expect(screen.queryByText(RE_ACCESS_FAILED)).toBeNull();
    fireEvent.click(section("In force").getByRole("button"));
    expect(await screen.findByText("TAF TGPY of-gaa=")).toBeInTheDocument();
    broken = false;
    choose("aa");
    await screen.findByRole("region", { name: "In force" });
    await waitFor(() =>
      expect(screen.queryByText(RE_ACCESS_FAILED)).toBeNull()
    );
    expect(screen.queryByRole("button", { name: "Draft a TAF" })).toBeNull();
  });
});

describe("TafDesk while a TAF is open and nobody touches the page", () => {
  const running = (over = {}) =>
    taf({
      issued_at: new Date(Date.now() - 5 * 3_600_000).toISOString(),
      place: "in_force",
      status: "issued",
      ...over,
    });
  const type = async (label: string, value: string) => {
    fireEvent.change(await screen.findByLabelText(label), {
      target: { value },
    });
  };
  const button = (name: string) => screen.getByRole("button", { name });
  const failing = (path: string, status = 500) =>
    http.get(`${BASE}/api/v1/${path}`, () => HttpResponse.json({}, { status }));

  /** Runs with a clock of its own. `wait` lets it pass. */
  async function onClock(
    run: (wait: (seconds: number) => Promise<void>) => Promise<void>
  ) {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      await run((seconds) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(seconds * 1000);
        })
      );
    } finally {
      vi.useRealTimers();
    }
  }

  it("says of its own reads that nobody asked for them, and of no other", async () => {
    await onClock(async (wait) => {
      rows = [running()];
      renderDesk();
      await openRow(RE_ROW);
      await type("Amendment reason", "Wind changed");
      const sorted = () => reads.map((read) => read.path).sort();
      // The open TAF as well: a new report changes its check, and no list says so.
      const every = [
        "tafs",
        "tafs",
        "tafs",
        "tafs",
        "tafs/next-window",
        "tafs/t1",
      ];
      expect(sorted()).toEqual(every);
      expect(reads.some((read) => read.background)).toBe(false);

      reads = [];
      await wait(30);
      await waitFor(() => expect(sorted()).toEqual(every));
      expect(reads.every((read) => read.background)).toBe(true);

      // Nor of what follows from such a read.
      reads = [];
      rows = [running({ place: "replaced" })];
      await wait(30);
      await waitFor(() =>
        expect(sorted()).toEqual(expect.arrayContaining(every))
      );
      expect(reads.every((read) => read.background)).toBe(true);

      // Nobody sees a hidden page, so it reads nothing.
      reads = [];
      const hidden = vi.spyOn(document, "visibilityState", "get");
      hidden.mockReturnValue("hidden");
      await wait(60);
      expect(reads).toEqual([]);
      hidden.mockRestore();
    });
  });

  it("counts the read before an amendment as asked for", async () => {
    rows = [running()];
    server.use(
      record("t1/amend", () => HttpResponse.json({}, { status: 409 }))
    );
    renderDesk();
    await openRow(RE_ROW);
    await type("Amendment reason", "Wind changed");
    reads = [];
    fireEvent.click(button("Amend this TAF"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(reads).toEqual([{ background: false, path: "tafs" }]);
  });

  it("keeps Amend and Cancel, off and with the reason, and the typed text", async () => {
    await onClock(async (wait) => {
      rows = [running()];
      renderDesk();
      await openRow(RE_ROW);
      await type("Amendment reason", "Wind changed");
      await type("Cancellation reason", "Issued in error");
      expect(button("Amend this TAF")).toBeEnabled();
      expect(button("Cancel TAF")).toBeEnabled();

      const off = async (reason: string) => {
        expect(await screen.findAllByText(reason)).toHaveLength(2);
        for (const name of ["Amend this TAF", "Cancel TAF"]) {
          expect(button(name)).toBeDisabled();
          expect(button(name)).toHaveAccessibleDescription(reason);
        }
        expect(screen.getByLabelText("Amendment reason")).toHaveValue(
          "Wind changed"
        );
        expect(screen.getByLabelText("Cancellation reason")).toHaveValue(
          "Issued in error"
        );
      };
      server.use(failing("aviationmet/org/tafs"));
      await wait(150);
      await off("We cannot tell which TAF is in force.");
      server.resetHandlers();
      await wait(30);
      await waitFor(() => expect(button("Amend this TAF")).toBeEnabled());

      rows = [running({ id: "new" }), running({ place: "replaced" })];
      await wait(30);
      await off("A later TAF replaced this one.");
    });
  });

  it("follows a TAF that a colleague cancels, and says so on the button", async () => {
    await onClock(async (wait) => {
      rows = [running()];
      renderDesk();
      await openRow(RE_ROW);
      await type("Amendment reason", "Wind changed");
      rows = [running({ place: "cancelled", status: "cancelled" })];
      await wait(30);
      expect(
        await screen.findByRole("button", { name: "Amend the cancelled TAF" })
      ).toBeEnabled();
      expect(screen.getByLabelText("Amendment reason")).toHaveValue(
        "Wind changed"
      );
      expect(button("Cancel TAF")).toBeDisabled();
      expect(button("Cancel TAF")).toHaveAccessibleDescription(
        "This TAF was cancelled."
      );
    });
  });

  it("follows a draft that a colleague checks, and keeps what is being edited", async () => {
    me = "alice";
    await onClock(async (wait) => {
      const w = routineWindow();
      const draft = { valid_from: w.from, valid_to: w.to };
      rows = [taf(draft)];
      renderDesk();
      await openRow(RE_ROW);
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit draft" })
      );
      await type("Aerodrome (ICAO)", "TGPZ");
      rows = [taf({ ...draft, checked_by: "bob", status: "checked" })];
      await wait(30);
      expect(
        await screen.findByText("Checked, ready to issue", { selector: "p" })
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Aerodrome (ICAO)")).toHaveValue("TGPZ");
      // Issue would send the stored text, not the one in the editor.
      const unsaved = "Save or close your changes first.";
      expect(screen.getByText(unsaved)).toBeInTheDocument();
      for (const name of ["Check", "Issue", "Discard draft"]) {
        expect(screen.queryByRole("button", { name })).toBeNull();
      }
      fireEvent.click(button("Close"));
      expect(button("Issue")).toBeEnabled();
      expect(screen.queryByText(unsaved)).toBeNull();
    });
  });

  it("keeps the open TAF when it cannot be read again, says so and tries again", async () => {
    await onClock(async (wait) => {
      rows = [running()];
      renderDesk();
      await openRow(RE_ROW);
      await type("Amendment reason", "Wind changed");
      rows = [running({ place: "replaced" })];
      server.use(failing("aviationmet/org/tafs/t1"));
      await wait(30);
      const note = "This TAF could not be read again, so it may have changed.";
      expect(await screen.findByText(note)).toBeInTheDocument();
      expect(screen.getByLabelText("TAF text")).toBeInTheDocument();
      expect(screen.getByLabelText("Amendment reason")).toHaveValue(
        "Wind changed"
      );
      server.resetHandlers();
      await wait(30);
      await waitFor(() => expect(screen.queryByText(note)).toBeNull());

      rows = [running()];
      server.use(failing("aviationmet/org/tafs/t1"));
      await wait(30);
      expect(await screen.findByText(note)).toBeInTheDocument();
      server.resetHandlers();
      reads = [];
      fireEvent.click(button("Read this TAF again"));
      await waitFor(() => expect(screen.queryByText(note)).toBeNull());
      expect(reads).toContainEqual({ background: false, path: "tafs/t1" });
    });
  });

  it("says that an amendment is too late while it is edited, and keeps the text", async () => {
    me = "bob";
    await onClock(async (wait) => {
      const w = routineWindow();
      const draft = {
        drafted_by: "bob",
        message_type: "AMD",
        supersedes_id: "t0",
        valid_from: w.from,
        valid_to: w.to,
      };
      const old = taf({ id: "t0", place: "in_force", status: "issued" });
      rows = [taf({ ...draft, overtaken: false }), old];
      renderDesk();
      await openRow(RE_AMENDMENT);
      fireEvent.click(
        await screen.findByRole("button", { name: "Edit draft" })
      );
      const field = { selector: "#base-vis" };
      const visibility = () => screen.getByLabelText("Visibility (m)", field);
      await screen.findByLabelText("Visibility (m)", field);
      fireEvent.change(visibility(), { target: { value: "4000" } });
      rows = [
        taf({ ...draft, overtaken: true }),
        { ...old, place: "replaced" },
      ];
      await wait(30);
      expect(await screen.findByText(RE_OVERTAKEN)).toBeInTheDocument();
      expect(visibility()).toHaveValue("4000");
      // It would take the text in the editor away.
      const discard = { name: "Discard amendment" };
      expect(screen.queryByRole("button", discard)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.getByRole("button", discard)).toBeEnabled();
    });
  });

  it("keeps a half written TAF when any later read is refused or fails", async () => {
    await onClock(async (wait) => {
      renderDesk();
      fireEvent.click(
        await screen.findByRole("button", { name: "Draft a TAF" })
      );
      await type("Aerodrome (ICAO)", "TGPZ");
      server.use(
        failing("aviationmet/org/tafs", 403),
        failing("aviationmet/org/access/me"),
        failing("organisations/mine"),
        failing("auth/users/me")
      );
      await wait(90);
      // The connection comes back: everything older than a minute is read again.
      const again = vi.fn();
      server.events.on("response:mocked", ({ request }) => {
        again(new URL(request.url).pathname);
      });
      act(() => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      });
      await waitFor(() => {
        for (const path of ["organisations/mine", "auth/users/me"]) {
          expect(again).toHaveBeenCalledWith(`/api/v1/${path}`);
        }
      });
      server.events.removeAllListeners();
      expect(await screen.findByText(RE_DENIED)).toBeInTheDocument();
      expect(screen.getByLabelText("Aerodrome (ICAO)")).toHaveValue("TGPZ");
      expect(button("Draft a TAF")).toBeInTheDocument();
      expect(screen.queryByText(RE_ACCESS_FAILED)).toBeNull();
    });
  });
});

describe("TafDesk amend and cancel", () => {
  it("amends an issued TAF with a reason, then opens the AMD draft", async () => {
    rows = [taf({ place: "in_force", status: "issued" })];
    server.use(
      record("t1/amend", () =>
        HttpResponse.json(
          taf({
            id: "t2",
            message_type: "AMD",
            supersedes_id: "t1",
            reason: "Wind changed",
          }),
          { status: 201 }
        )
      ),
      http.get(`${API}/tafs/t2`, () =>
        HttpResponse.json(
          taf({
            id: "t2",
            message_type: "AMD",
            supersedes_id: "t1",
            reason: "Wind changed",
          })
        )
      )
    );
    renderDesk();
    await openRow(RE_ROW);
    fireEvent.click(
      await screen.findByRole("button", { name: "Amend this TAF" })
    );
    expect(await screen.findByText(RE_REASON)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Amendment reason"), {
      target: { value: "Wind changed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Amend this TAF" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({ reason: "Wind changed" });
    expect(await screen.findByText("Reason: Wind changed")).toBeTruthy();
  });

  it("says on the draft that complete changes are part of the base forecast", async () => {
    const amendment = { message_type: "AMD", supersedes_id: "gone" };
    rows = [taf({ ...amendment, changes_taken_in_at: "2026-12-23T10:37:00Z" })];
    renderDesk();
    await openRow(RE_AMENDMENT);
    expect(await screen.findByText(RE_TAKEN_IN)).toBeTruthy();
    cleanup();
    // Undefined: the API of before a release does not send it.
    for (const none of [null, undefined]) {
      rows = [taf({ ...amendment, changes_taken_in_at: none })];
      renderDesk();
      await openRow(RE_AMENDMENT);
      expect(await screen.findByText("Timeline")).toBeTruthy();
      expect(screen.queryByText(RE_TAKEN_IN)).toBeNull();
      cleanup();
    }
  });

  it("lets the drafter set aside a checked amendment that cannot be issued", async () => {
    const stranded = {
      checked_at: "2026-12-17T09:00:00Z",
      checked_by: "carol",
      message_type: "AMD",
      status: "checked",
      supersedes_id: "gone",
    };
    const button = (name: string) => screen.queryByRole("button", { name });
    server.use(
      record("t1/discard", () =>
        HttpResponse.json(taf({ ...stranded, status: "discarded" }))
      )
    );
    // It can still be issued: nothing to discard.
    rows = [taf({ ...stranded, drafted_by: "bob", overtaken: false })];
    renderDesk();
    await openRow(RE_AMENDMENT);
    expect(await screen.findByRole("button", { name: "Issue" })).toBeEnabled();
    expect(button("Discard amendment")).toBeNull();
    expect(screen.queryByText(RE_OVERTAKEN)).toBeNull();
    cleanup();
    // Not of this forecaster.
    rows = [taf({ ...stranded, overtaken: true })];
    renderDesk();
    await openRow(RE_AMENDMENT);
    expect(await screen.findByText(RE_OVERTAKEN)).toBeInTheDocument();
    expect(button("Issue")).toBeNull();
    expect(button("Discard amendment")).toBeNull();
    cleanup();
    rows = [taf({ ...stranded, drafted_by: "bob", overtaken: true })];
    renderDesk();
    await openRow(RE_AMENDMENT);
    expect(await screen.findByText(RE_OVERTAKEN)).toBeInTheDocument();
    expect(button("Issue")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discard amendment" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.url).toContain("/tafs/t1/discard");
  });

  it("cancels only after the confirm dialog", async () => {
    rows = [taf({ place: "in_force", status: "issued" })];
    server.use(
      record("t1/cancel", () =>
        HttpResponse.json(
          taf({ id: "t3", message_type: "CNL", status: "issued" }),
          { status: 201 }
        )
      )
    );
    renderDesk();
    await openRow(RE_ROW);
    fireEvent.change(await screen.findByLabelText("Cancellation reason"), {
      target: { value: "Issued in error" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel TAF" }));
    expect(posts).toHaveLength(0);
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm cancel" })
    );
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({ reason: "Issued in error" });
    // The form stays, so the window has to close by itself.
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("closes the confirm dialog on a refusal too, and says why on the page", async () => {
    rows = [taf({ place: "in_force", status: "issued" })];
    const why = "A newer TAF was issued for this period.";
    server.use(
      record("t1/cancel", () =>
        HttpResponse.json({ detail: why }, { status: 409 })
      )
    );
    renderDesk();
    await openRow(RE_ROW);
    fireEvent.change(await screen.findByLabelText("Cancellation reason"), {
      target: { value: "Issued in error" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel TAF" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm cancel" })
    );
    const told = await screen.findByText(why, { exact: false });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(told).toBeVisible();
    expect(screen.getByLabelText("Cancellation reason")).toHaveValue(
      "Issued in error"
    );
  });

  it("shows no Amend or Cancel without the keys, nor on an ended or cancelled TAF", async () => {
    keys = ["aviationmet.tafs.read"];
    rows = [taf({ place: "in_force", status: "issued" })];
    renderDesk();
    await openRow(RE_ROW);
    await screen.findByLabelText("TAF text");
    expect(screen.queryByRole("button", { name: "Amend this TAF" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel TAF" })).toBeNull();
    cleanup();
    keys = ALL_KEYS;
    rows = [taf({ status: "issued", valid_to: "2020-01-01T00:00:00Z" })];
    renderDesk();
    await openRow(RE_ROW);
    await screen.findByLabelText("TAF text");
    expect(screen.queryByRole("button", { name: "Cancel TAF" })).toBeNull();
  });
});

describe("TafDesk when a press cannot go out at once", () => {
  const LABELS = {
    amend: "Amendment reason",
    cancel: "Cancellation reason",
  } as const;
  const CLOSED = {
    amend:
      "Nothing was sent: the TAF for TGPY was closed before the amendment could go out.",
    cancel:
      "Nothing was sent: the TAF for TGPY was closed before the cancellation could go out.",
  } as const;
  type Action = keyof typeof LABELS;
  const ACTIONS: Action[] = ["amend", "cancel"];
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  const send = (action: Action) => {
    press(action === "amend" ? "Amend this TAF" : "Cancel TAF");
    if (action === "cancel") press("Confirm cancel");
  };
  /** Long enough for all that is under way to be answered. */
  const settle = () =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)));
  const signal = (there: boolean) => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(there);
    act(() => {
      window.dispatchEvent(new Event(there ? "online" : "offline"));
    });
    expect(onlineManager.isOnline()).toBe(there);
  };

  /** An open TAF with a reason typed, on the query client of the app itself. */
  async function ready(action: Action) {
    rows = [
      taf({ place: "in_force", status: "issued" }),
      taf({ id: "t2", message_type: "AMD" }),
    ];
    server.use(
      record(`t1/${action}`, () =>
        HttpResponse.json({ detail: "Refused." }, { status: 409 })
      )
    );
    const desk = renderDesk(appClient);
    await openRow(RE_ROW);
    fireEvent.change(await screen.findByLabelText(LABELS[action]), {
      target: { value: "Wind changed" },
    });
    return desk;
  }

  /** The read before the write is under way until this lets it be answered. */
  async function pressAndHold(action: Action) {
    const held = Promise.withResolvers<void>();
    let asked = 0;
    server.use(
      http.get(`${API}/tafs`, async () => {
        asked += 1;
        await held.promise;
        return HttpResponse.json(page([rows[0]]));
      })
    );
    send(action);
    await waitFor(() => expect(asked).toBe(1));
    // Said while it lasts, so that nobody leaves in the belief that it is done.
    expect(screen.getByText(RE_READING)).toBeVisible();
    return held.resolve;
  }

  afterEach(() => {
    signal(true);
    vi.useRealTimers();
    vi.restoreAllMocks();
    cleanup();
    appClient.clear();
  });

  it.each(ACTIONS)(
    "never sends a %s pressed without signal later",
    async (action) => {
      await ready(action);
      signal(false);
      send(action);
      await settle();
      const told = screen.queryByText(NOT_SENT);

      signal(true);
      await settle();
      expect(posts).toEqual([]);
      expect(told).not.toBeNull();
      expect(screen.getByLabelText(LABELS[action])).toHaveValue("Wind changed");

      // Only a new press sends it, once. From then on nothing calls it unsent.
      const answer = await pressAndHold(action);
      expect(screen.queryByText(NOT_SENT)).toBeNull();
      answer();
      await screen.findByText("Refused.", { exact: false });
      await settle();
      expect(posts).toHaveLength(1);
      expect(screen.queryByText(RE_READING)).toBeNull();
    }
  );

  it("brings the answer into view when it stands below the screen", async () => {
    await ready("cancel");
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const place = vi.spyOn(Element.prototype, "getBoundingClientRect");
    try {
      const bottom = window.innerHeight + 40;
      place.mockReturnValue({ bottom, top: 0 } as DOMRect);
      signal(false);
      send("cancel");
      const told = await screen.findByText(NOT_SENT);
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
      expect(scroll.mock.contexts).toContain(told.closest('[role="alert"]'));
    } finally {
      place.mockRestore();
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it.each(ACTIONS)(
    "holds no %s while only the query library calls it offline",
    async (action) => {
      await ready(action);
      act(() => onlineManager.setOnline(false));
      send(action);
      await waitFor(() => expect(posts).toHaveLength(1));
      act(() => onlineManager.setOnline(true));
      await settle();
      expect(posts).toHaveLength(1);
    }
  );

  it.each(ACTIONS)(
    "sends no %s when the signal goes during the reading",
    async (action) => {
      await ready(action);
      const answer = await pressAndHold(action);
      signal(false);
      await settle();
      const told = screen.queryByText(RE_SIGNAL_WENT);

      signal(true);
      answer();
      await settle();
      expect(posts).toEqual([]);
      expect(await screen.findByText(RE_SIGNAL_WENT)).toBeVisible();
      expect(told).not.toBeNull();
    }
  );

  it.each(ACTIONS)(
    "sends no %s when the reading took too long",
    async (action) => {
      await ready(action);
      const answer = await pressAndHold(action);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 16_000);
      answer();
      await settle();
      expect(posts).toEqual([]);
      expect(await screen.findByText(RE_TOO_LONG)).toBeVisible();
    }
  );

  it.each(ACTIONS)(
    "sends no %s for a TAF that was closed meanwhile, and says so",
    async (action) => {
      const said = vi.spyOn(toast, "error");
      const taken = vi.spyOn(toast, "dismiss");
      await ready(action);
      const answer = await pressAndHold(action);
      await openRow(RE_AMENDMENT);
      await waitFor(() => expect(said).toHaveBeenCalledTimes(1));
      expect(said.mock.calls[0]?.[0]).toBe(CLOSED[action]);
      answer();
      await settle();
      expect(posts).toEqual([]);

      // A new press for the same TAF: nothing is left that calls it unsent.
      const id = said.mock.calls[0]?.[1]?.id;
      expect(id).toBeTruthy();
      taken.mockClear();
      await openRow(RE_ROW);
      fireEvent.change(await screen.findByLabelText(LABELS[action]), {
        target: { value: "Wind changed" },
      });
      send(action);
      expect(taken).toHaveBeenCalledWith(id);
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(said).toHaveBeenCalledTimes(1);
    }
  );

  it.each(ACTIONS)(
    "sends no %s when the page is left meanwhile, and says so",
    async (action) => {
      const said = vi.spyOn(toast, "error");
      const desk = await ready(action);
      const answer = await pressAndHold(action);
      desk.unmount();
      answer();
      await settle();
      expect(posts).toEqual([]);
      expect(said.mock.calls.map(([words]) => words)).toEqual([CLOSED[action]]);
    }
  );
});

describe("TafDesk drafting", () => {
  it("prefills the next routine window and refuses an off-schedule start before sending", async () => {
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    const from = (await screen.findByLabelText(
      "Valid from"
    )) as HTMLInputElement;
    await waitFor(() => expect(from.value).toBe(routineWindow().fromInput));
    expect((screen.getByLabelText("Valid to") as HTMLInputElement).value).toBe(
      routineWindow().toInput
    );
    fireEvent.change(
      screen.getByLabelText("Wind speed (kt)", { selector: "#base-speed" }),
      {
        target: { value: "10" },
      }
    );
    fireEvent.change(
      screen.getByLabelText("Visibility (m)", { selector: "#base-vis" }),
      {
        target: { value: "9999" },
      }
    );
    fireEvent.change(from, { target: { value: "2099-12-17T13:00" } });
    fireEvent.change(screen.getByLabelText("Valid to"), {
      target: { value: "2099-12-18T13:00" },
    });
    server.use(record("", () => HttpResponse.json(taf(), { status: 201 })));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText(RE_VALID_START)).toBeTruthy();
    expect(posts).toHaveLength(0);
  });

  it("saves a valid routine TAF as a draft", async () => {
    server.use(
      http.post(`${API}/tafs`, async ({ request }) => {
        posts.push({ body: await request.json(), url: "create" });
        return HttpResponse.json(taf(), { status: 201 });
      })
    );
    rows = [];
    renderDesk();
    fireEvent.click(await screen.findByRole("button", { name: "Draft a TAF" }));
    const from = (await screen.findByLabelText(
      "Valid from"
    )) as HTMLInputElement;
    await waitFor(() => expect(from.value).toBe(routineWindow().fromInput));
    fireEvent.change(
      screen.getByLabelText("Wind speed (kt)", { selector: "#base-speed" }),
      {
        target: { value: "10" },
      }
    );
    fireEvent.change(
      screen.getByLabelText("Visibility (m)", { selector: "#base-vis" }),
      {
        target: { value: "9999" },
      }
    );
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toMatchObject({
      aerodrome: "TGPY",
      valid_from: routineWindow().from.replace(":00Z", ":00.000Z"),
      valid_to: routineWindow().to.replace(":00Z", ":00.000Z"),
    });
  });
});

describe("TafDesk editing", () => {
  const forecast = {
    base: {
      cavok: false,
      clouds: [{ amount: "SCT", cloud_type: null, height_ft: 2000 }],
      gust_kt: null,
      visibility_m: 9999,
      weather: [],
      wind_direction_deg: 90,
      wind_speed_kt: 12,
    },
    changes: [],
  };

  it("lets the drafter edit a draft, filled from the stored forecast", async () => {
    me = "alice";
    rows = [
      taf({
        forecast,
        valid_from: routineWindow().from,
        valid_to: routineWindow().to,
      }),
    ];
    server.use(
      http.put(`${API}/tafs/t1`, async ({ request }) => {
        posts.push({ body: await request.json(), url: "update" });
        return HttpResponse.json(taf({ forecast }));
      })
    );
    renderDesk();
    await openRow(RE_ROW);
    fireEvent.click(await screen.findByRole("button", { name: "Edit draft" }));
    const speed = (await screen.findByLabelText("Wind speed (kt)", {
      selector: "#base-speed",
    })) as HTMLInputElement;
    expect(speed.value).toBe("12");
    expect(
      (
        screen.getByLabelText("Cloud", {
          selector: "#base-cloud",
        }) as HTMLInputElement
      ).value
    ).toBe("SCT020");
    fireEvent.change(speed, { target: { value: "15" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toMatchObject({
      forecast: { base: { wind_speed_kt: 15 } },
    });
  });

  it("does not offer Edit to someone who did not draft it", async () => {
    rows = [taf({ forecast })];
    renderDesk();
    await openRow(RE_ROW);
    await screen.findByLabelText("TAF text");
    expect(screen.queryByRole("button", { name: "Edit draft" })).toBeNull();
  });
});
