import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadActions: vi.fn(),
  loadDraft: vi.fn(),
  loadProjects: vi.fn(),
  loadReport: vi.fn(),
  loadReports: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({ accessToken: "tok", email: "a@example.com" }),
}));
vi.mock("@/lib/reports", () => ({
  ...loads,
  ACTIONS_ON_PAGE: 50,
  REPORTS_ON_PAGE: 31,
  REPORT_CONFLICTS: {},
}));

import { ReportFrame } from "@/components/report-frame";
import ActionsPage from "./actions/page";
import EditDailyReportPage from "./daily/[id]/edit/page";
import DailyReportPage from "./daily/[id]/page";
import DailyReportsPage from "./daily/page";
import ProjectsPage from "./projects/page";

const DROP = /^Drop:/u;
const DONE = /^Done:/u;
const CHANGED_SINCE = /1 log entry of this day was written or changed/u;
const NOT_SENT = /Started, not sent/u;
const DAY_NOT_OVER = /The day is not over/u;

/**
 * The pages draw everything inside `ReportFrame`, an async component the test
 * renderer cannot wait for, so its element is taken and awaited here.
 */
async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  expect(element.type).toBe(ReportFrame);
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}

const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});
const params = Promise.resolve({ org: "gaa", id: "olr_1" });
const none = Promise.resolve({});

const content = {
  covers_until: "2026-12-23T04:00:00Z",
  whole_day: true,
  own: { staffing: "One short", equipment: null, works: null, remark: null },
  parts: [
    {
      key: "log",
      title: "Operations log",
      state: "reported",
      note: null,
      total: 4,
      lines: [
        {
          at: "2026-12-22T16:00:00Z",
          text: "Runway inspected",
          details: [],
          group: "Runway",
          person_name: null,
          late: false,
          kind: "opslog.entry",
          id: "ole_1",
        },
      ],
    },
    {
      key: "handovers",
      title: "Shift handovers",
      state: "not_reported",
      note: "No shift was handed over on this day.",
      total: 0,
      lines: [],
    },
    {
      key: "incidents",
      title: "Incidents",
      state: "hidden",
      note: "Your role does not include this part.",
      total: 0,
      lines: [],
    },
  ],
};
const version = {
  number: 2,
  submitted_at: "2026-12-23T11:00:00Z",
  submitted_by_name: "Alex Sample",
  reason: "An entry was forgotten",
};
const report = {
  id: "olr_1",
  day: "2026-12-22",
  airport: "TGPZ",
  latest: version,
  version,
  versions: [version, { ...version, number: 1, reason: null }],
  entries_since: 1,
  content,
};
const action = {
  id: "ole_1",
  log_id: "olg_1",
  log_name: "Operations",
  airport: null,
  text: "Renew the light",
  location: null,
  private: false,
  state: "open",
  owner_id: "u-1",
  owner_name: "Alex Sample",
  team: "Electrical",
  due_on: "2026-12-20",
  late: true,
  record: null,
  opened_at: "2026-12-19T11:00:00Z",
  started_at: null,
  closed_at: null,
  closed_by_name: null,
  dropped_reason: null,
};
const actionData = (people: unknown) =>
  ok({
    page: { data: [action], count: 1, unfinished: 1, late: 1 },
    people,
    logs: [{ id: "olg_1", name: "Operations" }],
  });

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("a sent daily report", () => {
  it("reads not reported for what is missing, and never as empty", async () => {
    loads.loadReport.mockResolvedValue(ok(report));
    await show(DailyReportPage({ params, searchParams: none }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Tuesday, 22 December 2026"
    );
    const handovers = screen.getByRole("region", { name: "Shift handovers" });
    expect(handovers).toHaveTextContent(
      "Not reported. No shift was handed over on this day."
    );
    expect(screen.getByRole("region", { name: "Incidents" })).toHaveTextContent(
      "Your role does not include this part."
    );
    expect(
      screen.getByRole("region", { name: "Equipment out of service" })
    ).toHaveTextContent("Not reported.");
    const log = screen.getByRole("region", { name: "Operations log (4)" });
    expect(log).toHaveTextContent("3 more are not listed here");
    expect(
      within(log).getByRole("link", { name: "Runway inspected" })
    ).toHaveAttribute("href", "/gaa/log/entries/ole_1");
  });

  it("says what changed since, and gives the PDF of the version read", async () => {
    loads.loadReport.mockResolvedValue(ok(report));
    await show(DailyReportPage({ params, searchParams: none }));
    expect(screen.getByText(CHANGED_SINCE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download PDF" })).toHaveAttribute(
      "href",
      "/api/org/gaa/daily/olr_1/pdf?version=2"
    );
  });

  it("offers no PDF while nothing was sent", async () => {
    loads.loadReport.mockResolvedValue(
      ok({
        ...report,
        latest: null,
        version: null,
        versions: [],
        content: null,
      })
    );
    await show(DailyReportPage({ params, searchParams: none }));
    expect(screen.queryByRole("link", { name: "Download PDF" })).toBeNull();
    expect(screen.getByText(NOT_SENT)).toBeInTheDocument();
  });

  it("asks for a version only when the address names one", async () => {
    loads.loadReport.mockResolvedValue(ok(report));
    await show(
      DailyReportPage({
        params,
        searchParams: Promise.resolve({ version: "1x" }),
      })
    );
    expect(loads.loadReport).toHaveBeenCalledWith(
      "tok",
      "gaa",
      "olr_1",
      undefined
    );
  });
});

describe("completing a daily report", () => {
  const draft = {
    ...report,
    revision: 7,
    updated_at: "2026-12-23T10:00:00Z",
    updated_by_name: "Alex Sample",
  };

  it("needs a reason once it was sent", async () => {
    loads.loadDraft.mockResolvedValue(ok(draft));
    await show(EditDailyReportPage({ params }));
    expect(screen.getByLabelText("Why does the report change?")).toBeRequired();
    expect(screen.getByLabelText("Staffing")).toHaveValue("One short");
    expect(document.querySelector('[name="revision"]')).toHaveValue("7");
  });

  it("asks no reason the first time and warns when the day goes on", async () => {
    loads.loadDraft.mockResolvedValue(
      ok({
        ...draft,
        latest: null,
        content: { ...content, whole_day: false },
      })
    );
    await show(EditDailyReportPage({ params }));
    expect(screen.queryByLabelText("Why does the report change?")).toBeNull();
    expect(screen.getByText(DAY_NOT_OVER)).toBeInTheDocument();
  });
});

describe("the list of daily reports", () => {
  it("offers the airports and says which report is not sent", async () => {
    loads.loadReports.mockResolvedValue(
      ok({
        data: [{ id: "olr_1", day: "2026-12-22", airport: null, latest: null }],
        airports: ["TGPY", "TGPZ"],
        today: "2026-12-23",
        has_more: false,
      })
    );
    await show(DailyReportsPage({ params, searchParams: none }));
    expect(screen.getByLabelText("Day")).toHaveValue("2026-12-23");
    expect(
      within(screen.getByLabelText("Airport")).getAllByRole("option")
    ).toHaveLength(2);
    expect(screen.getByText("Started, not sent")).toBeInTheDocument();
  });
});

describe("the actions", () => {
  it("write late in words and offer each step", async () => {
    loads.loadActions.mockResolvedValue(
      actionData([{ id: "u-1", name: "Alex Sample" }])
    );
    await show(ActionsPage({ params, searchParams: none }));
    const [row] = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.includes("Renew the light"));
    expect(row).toHaveTextContent("Late");
    expect(row).toHaveTextContent("Alex Sample, Electrical");
    expect(screen.getByRole("button", { name: DONE })).toBeInTheDocument();
    expect(screen.getByText("Who and when")).toBeInTheDocument();
  });

  it("keep giving and dropping away from a person who may not", async () => {
    loads.loadActions.mockResolvedValue(actionData(null));
    await show(ActionsPage({ params, searchParams: none }));
    expect(screen.queryByText("Write an action")).toBeNull();
    expect(screen.queryByText(DROP)).toBeNull();
    expect(screen.getByRole("button", { name: DONE })).toBeInTheDocument();
  });

  it("start from a known record only", async () => {
    loads.loadActions.mockResolvedValue(actionData([]));
    await show(
      ActionsPage({
        params,
        searchParams: Promise.resolve({ kind: "opslog.handover", id: "olh_1" }),
      })
    );
    expect(document.querySelector('[name="source_id"]')).toHaveValue("olh_1");
    cleanup();
    await show(
      ActionsPage({
        params,
        searchParams: Promise.resolve({ kind: "other.kind", id: "x" }),
      })
    );
    expect(document.querySelector('[name="source_id"]')).toBeNull();
  });
});

describe("the projects", () => {
  it("say not reported until a note is written", async () => {
    loads.loadProjects.mockResolvedValue(
      ok({
        airports: [null],
        projects: [
          { id: "olp_1", name: "Apron lights", airport: null, latest: null },
        ],
      })
    );
    await show(ProjectsPage({ params }));
    expect(screen.getByText("Not reported.")).toBeInTheDocument();
    expect(screen.queryByLabelText("In the report of")).toBeNull();
  });

  it("say so when they are not part of the role", async () => {
    loads.loadProjects.mockResolvedValue({ kind: "no-access" });
    await show(ProjectsPage({ params }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The projects are not part of your role"
    );
  });
});
