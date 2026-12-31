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
  Shell: ({
    children,
    menu,
  }: {
    children: ReactNode;
    menu?: { safety: boolean };
  }) => <main data-safety={menu?.safety ?? false}>{children}</main>,
}));
const hasSafety = vi.hoisted(() => vi.fn());
vi.mock("@/lib/safety/load", () => ({ hasSafety }));
vi.mock("@/lib/actions", () => ({
  membershipFor: () => Promise.resolve(undefined),
}));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({
      accessToken: "tok",
      email: "a@example.com",
      userId: "u-me",
    }),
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
const PAST_AIRPORT = /TGPZ.*earlier days/u;
const CHANGE_ROUTE = /\/change$/u;
const UUID = /^[\da-f-]{36}$/u;
const DONE = /^Done:/u;
const CHANGED_SINCE = /1 log entry of this day was written or changed/u;
const SEND = /^Send/u;
const LOSES = /Version 2 holds Incidents/u;
const NOT_SENT = /Started, not sent/u;
const WHO = /^Who does it/u;
const LEFT_OUT = /2 more people are not in this list/u;
const FURTHER_DOWN = /further down the list/u;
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
      gaps: ["Airport not stated on: Night desk."],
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
      gaps: [],
      total: 0,
      lines: [],
    },
    {
      key: "incidents",
      title: "Incidents",
      state: "hidden",
      note: "Your role does not include this part.",
      gaps: [],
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
  updated_at: "2026-12-23T10:00:00.123456Z",
};
const actionData = (people: unknown, row: object = action) =>
  ok({
    page: { data: [row], count: 1, unfinished: 1, late: 1 },
    people,
    peopleLeftOut: 2,
    logs: [{ id: "olg_1", name: "Operations" }],
  });

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("the menu of a report page", () => {
  it.each([true, false])("follows who may read Safety (%s)", async (may) => {
    hasSafety.mockResolvedValue(may);
    loads.loadReport.mockResolvedValue(ok(report));
    await show(DailyReportPage({ params, searchParams: none }));
    expect(hasSafety).toHaveBeenCalledWith("tok", "gaa");
    expect(screen.getByRole("main")).toHaveAttribute("data-safety", `${may}`);
  });
});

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
    expect(log).toHaveTextContent("Airport not stated on: Night desk.");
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
    seen_key: "read-1",
    cannot_send: null as string | null,
    updated_at: "2026-12-23T10:00:00Z",
    updated_by_name: "Alex Sample",
  };

  it("gives log entry and follow-up links a touch target below lg", async () => {
    loads.loadDraft.mockResolvedValue(
      ok({
        ...draft,
        content: {
          ...content,
          parts: [
            ...content.parts,
            {
              key: "actions",
              title: "Actions still to do",
              state: "reported",
              note: null,
              gaps: [],
              total: 1,
              lines: [
                {
                  at: null,
                  text: "Renew the light",
                  details: ["Open"],
                  group: null,
                  person_name: null,
                  late: false,
                  kind: "opslog.entry",
                  id: "ole_2",
                },
              ],
            },
          ],
        },
      })
    );
    await show(EditDailyReportPage({ params }));
    for (const [name, id] of [
      ["Runway inspected", "ole_1"],
      ["Renew the light", "ole_2"],
    ]) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("href", `/gaa/log/entries/${id}`);
      expect(link).toHaveClass("max-lg:inline-block", "max-lg:min-h-11");
    }
  });

  it("needs a reason once it was sent", async () => {
    loads.loadDraft.mockResolvedValue(ok(draft));
    await show(EditDailyReportPage({ params }));
    expect(screen.getByLabelText("Why does the report change?")).toBeRequired();
    expect(screen.getByLabelText("Staffing")).toHaveValue("One short");
    expect(document.querySelector('[name="revision"]')).toHaveValue("7");
    expect(document.querySelector('[name="seen_key"]')).toHaveValue("read-1");
  });

  it("does not offer to send what would lose a part", async () => {
    loads.loadDraft.mockResolvedValue(
      ok({ ...draft, cannot_send: "Version 2 holds Incidents." })
    );
    await show(EditDailyReportPage({ params }));
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
    expect(screen.queryByLabelText("Why does the report change?")).toBeNull();
    expect(screen.getByText(LOSES)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save, send later" })
    ).toBeInTheDocument();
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
        past_airports: [],
        today: "2026-12-23",
        has_more: false,
      })
    );
    vi.useFakeTimers({
      now: new Date("2026-12-23T15:00:00Z"),
      toFake: ["Date"],
    });
    await show(DailyReportsPage({ params, searchParams: none }));
    expect(screen.getByLabelText("Day")).toHaveValue("2026-12-23");
    cleanup();
    vi.setSystemTime(new Date("2026-12-23T04:20:00Z"));
    await show(DailyReportsPage({ params, searchParams: none }));
    expect(screen.getByLabelText("Day")).toHaveValue("2026-12-22");
    vi.useRealTimers();
    expect(
      within(screen.getByLabelText("Airport")).getAllByRole("option")
    ).toHaveLength(2);
    expect(screen.getByText("Started, not sent")).toBeInTheDocument();
  });
});

describe("an airport that only archived logs name", () => {
  const justAfterMidnight = async (sent: string[]) => {
    loads.loadReports.mockResolvedValue(
      ok({
        data: sent.map((airport) => ({
          airport,
          day: "2026-12-22",
          id: `olr_${airport}`,
          latest: { number: 1, submitted_at: "2026-12-23T04:05:00Z" },
        })),
        airports: ["TGPY"],
        past_airports: ["TGPZ"],
        today: "2026-12-23",
        has_more: false,
      })
    );
    vi.useFakeTimers({
      now: new Date("2026-12-23T04:20:00Z"),
      toFake: ["Date"],
    });
    await show(DailyReportsPage({ params, searchParams: none }));
    vi.useRealTimers();
  };

  it("can be chosen, after the ones in use", async () => {
    await justAfterMidnight([]);
    const options = within(screen.getByLabelText("Airport"))
      .getAllByRole<HTMLOptionElement>("option")
      .map((option) => option.value);
    expect(options).toEqual(["TGPY", "TGPZ"]);
    expect(
      screen.getByRole("option", { name: PAST_AIRPORT })
    ).toBeInTheDocument();
  });

  it.each([
    ["is not waited for", ["TGPY"], "2026-12-23"],
    ["does not stand in for one in use", ["TGPZ"], "2026-12-22"],
  ])("%s when a day is done", async (_, sent, day) => {
    await justAfterMidnight(sent);
    expect(screen.getByLabelText("Day")).toHaveValue(day);
  });
});

describe("the actions", () => {
  it("gives action title links a touch target below lg", async () => {
    loads.loadActions.mockResolvedValue(actionData([]));
    await show(ActionsPage({ params, searchParams: none }));
    const title = screen.getByRole("link", { name: "Renew the light" });
    expect(title).toHaveAttribute("href", "/gaa/log/entries/ole_1");
    expect(title).toHaveClass("max-lg:inline-block", "max-lg:min-h-11");
  });

  it("write late in words and offer each step", async () => {
    loads.loadActions.mockResolvedValue(
      actionData([{ id: "u-1", name: "Alex Sample", sees_private: false }])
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

  it("mark the one just written, and give private work to who may see it", async () => {
    loads.loadActions.mockResolvedValue(
      actionData(
        [
          { id: "u-1", name: "Alex Sample", sees_private: false },
          { id: "u-2", name: "Kim Example", sees_private: true },
        ],
        { ...action, private: true }
      )
    );
    const made = (id: string) =>
      show(
        ActionsPage({ params, searchParams: Promise.resolve({ made: id }) })
      );
    await made("ole_1");
    expect(document.querySelector("#ole_1")).toHaveTextContent("Just added");
    const [fresh, given] = screen.getAllByLabelText(WHO);
    expect(fresh).toHaveTextContent("Alex Sample");
    // The present owner stays to see; nobody else without the right is offered.
    expect(within(given as HTMLElement).getAllByRole("option")).toHaveLength(3);
    expect(screen.getAllByText(LEFT_OUT)).toHaveLength(2);
    cleanup();
    await made("ole_9");
    expect(screen.getByRole("link", { name: FURTHER_DOWN })).toHaveAttribute(
      "href",
      "/gaa/log/entries/ole_9"
    );
  });

  it("say in the form what it showed, so an old form changes only its own field", async () => {
    loads.loadActions.mockResolvedValue(actionData([]));
    await show(ActionsPage({ params, searchParams: none }));
    const value = (name: string) => document.querySelector(`[name="${name}"]`);
    expect(value("was_owner_id")).toHaveValue("u-1");
    expect(value("was_team")).toHaveValue("Electrical");
    expect(value("was_due_on")).toHaveValue("2026-12-20");
  });

  it("keep giving and dropping away from a person who may not", async () => {
    loads.loadActions.mockResolvedValue(actionData(null));
    await show(ActionsPage({ params, searchParams: none }));
    expect(screen.queryByText("Write an action")).toBeNull();
    expect(screen.queryByText(DROP)).toBeNull();
    expect(screen.getByRole("button", { name: DONE })).toBeInTheDocument();
  });

  it("say in every form who opened the page", async () => {
    loads.loadActions.mockResolvedValue(actionData([]));
    await show(ActionsPage({ params, searchParams: none }));
    const forms = [...document.querySelectorAll('form[method="post"]')];
    expect(forms.length).toBeGreaterThan(3);
    for (const form of forms) {
      expect(form.querySelector('[name="writer"]')).toHaveValue("u-me");
    }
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

describe("what a form carries from the page", () => {
  const value = (form: HTMLFormElement, name: string) =>
    new FormData(form).get(name);

  it("is the version of the action, and one id for a new record", async () => {
    loads.loadActions.mockResolvedValue(
      actionData([{ id: "u-1", name: "Alex Sample", sees_private: false }])
    );
    await show(ActionsPage({ params, searchParams: none }));
    const forms = [...document.querySelectorAll("form")];
    const changes = forms.filter((form) =>
      CHANGE_ROUTE.test(form.getAttribute("action") ?? "")
    );
    expect(changes.map((form) => value(form, "change"))).toEqual(
      expect.arrayContaining(["done", "assign", "drop"])
    );
    for (const form of changes) {
      expect(value(form, "version")).toBe(action.updated_at);
    }
    const making = forms.filter((form) => !changes.includes(form));
    expect(making.map((form) => value(form, "request"))).toEqual([
      expect.stringMatching(UUID),
    ]);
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

  it("start the next note from the last one, so a risk stays until it is cleared", async () => {
    const latest = {
      id: "oln_1",
      next_step: "Lay the cable",
      percent: 40,
      risk: "The cable is late",
      state: "at_risk",
      week_of: "2026-12-21",
    };
    loads.loadProjects.mockResolvedValue(
      ok({
        airports: [null],
        projects: [{ id: "olp_1", name: "Fence", airport: null, latest }],
      })
    );
    await show(ProjectsPage({ params }));
    expect(document.querySelector('[name="latest"]')).toHaveValue("oln_1");
    expect(screen.getByLabelText("Next step")).toHaveValue("Lay the cable");
    expect(screen.getByLabelText("Risk, if there is one")).toHaveValue(
      "The cable is late"
    );
  });

  it("say so when they are not part of the role", async () => {
    loads.loadProjects.mockResolvedValue({ kind: "no-access" });
    await show(ProjectsPage({ params }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your role does not include the projects"
    );
  });
});
