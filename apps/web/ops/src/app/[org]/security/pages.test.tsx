import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadBoard: vi.fn(),
  loadNewReport: vi.fn(),
  loadReport: vi.fn(),
  loadRound: vi.fn(),
  loadShift: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({
      accessToken: "tok",
      email: "a@example.com",
      userId: "u-me",
    }),
}));
vi.mock("@/lib/guarding/data", async (original) => ({
  ...(await original<object>()),
  ...loads,
}));

import { ReportFrame } from "@/components/report-frame";
import SecurityPage from "./page";
import ReportPage from "./reports/[id]/page";
import NewReportPage from "./reports/new/page";
import RoundPage from "./rounds/[id]/page";
import ShiftPage from "./shifts/[id]/page";

const AT = "2026-12-27T12:00:00Z";
const ME = { name: "Ada Example", user_id: "u-me" };
const OTHER = { name: "Ben Example", user_id: "u-2" };
const NO_ANSWER = /Your role does not include the Security board/u;
const ALONE = /Why nobody else can/u;
const STOP = /with 1 point not checked/u;
const NOT_READ = /airport incidents could not be read/u;
const NO_AIRPORT = /has not chosen your airport yet/u;
const WHY = /Why it ends, with 1 point/u;
const ENDED_BY = /by Ada Example: Not here any more/u;
const NOBODY = /Nobody has accepted it yet/u;

async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}
const ok = (data: object) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data: { can: new Set(), userId: "u-me", walking: [], ...data },
});
const can = (...keys: string[]) => ({
  can: new Set(keys.map((key) => `guarding.${key}`)),
});
const params = Promise.resolve({ id: "r-1", org: "gaa" });
const none = Promise.resolve({});
const button = (name: string | RegExp) =>
  screen.queryByRole("button", { name });

const duty = (person: object, id: string) => ({
  ...person,
  duty_id: id,
  is_me: person === ME,
  since: AT,
});
const post = (officers: object[]) => ({
  archived: false,
  id: "p-1",
  name: "Post A",
  note: null,
  officers,
});
const board = (extra: object = {}) => ({
  airport: "TGPY",
  airports: ["TGPY"],
  no_airport: false,
  counted_from: AT,
  handover: null,
  my_round_id: null,
  patrols: [],
  posts: [post([])],
  reports_open: null,
  shift: null,
  ...extra,
});
const shift = (extra: object = {}) => ({
  accepted_alone: null,
  accepted_at: null,
  accepted_by: null,
  airport: "TGPY",
  handed_over_at: AT,
  handed_over_by: OTHER,
  id: "s-1",
  note: null,
  started_at: AT,
  started_by: OTHER,
  summary: { patrols: [], posts: [], reports_open: 2, reports_written: 1 },
  ...extra,
});

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("the board", () => {
  const open = () => show(SecurityPage({ params, searchParams: none }));

  it("offers a running round even without an active airport", async () => {
    loads.loadBoard.mockResolvedValue(
      ok({
        board: board({
          airport: null,
          airports: [],
          posts: [],
          my_round_id: "r-9",
        }),
        people: [],
      })
    );
    await open();
    expect(
      screen
        .getByRole("link", { name: "Go on with your round" })
        .getAttribute("href")
    ).toBe("/gaa/security/rounds/r-9");
  });

  it("carries the second airport to the report and keeps both choices", async () => {
    loads.loadBoard.mockResolvedValue(
      ok({
        ...can("reports.write"),
        board: board({ airport: "TGPZ", airports: ["TGPY", "TGPZ"] }),
        people: [],
      })
    );
    await open();
    const link = screen
      .getByRole("link", { name: "Write a report" })
      .getAttribute("href");
    expect(link).toBe("/gaa/security/reports/new?airport=TGPZ");
    cleanup();
    loads.loadNewReport.mockResolvedValue(ok({ airport: "TGPY" }));
    const page = await NewReportPage({
      params,
      searchParams: Promise.resolve({ airport: "TGPZ" }),
    });
    expect((page.props as { path: string }).path).toBe(link);
    await show(Promise.resolve(page));
    const select = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Airport",
    });
    expect(select.value).toBe("TGPZ");
    expect(Array.from(select.options, (option) => option.value)).toEqual([
      "",
      "TGPY",
      "TGPZ",
    ]);
    expect(select.form?.getAttribute("action")).toBe(
      "/api/org/gaa/security/register/report?airport=TGPZ"
    );
  });

  it("lets both report texts hold 5000 supplementary letters", async () => {
    loads.loadNewReport.mockResolvedValue(ok({ airport: "TGPY" }));
    await show(NewReportPage({ params, searchParams: none }));
    for (const field of screen
      .getAllByRole<HTMLTextAreaElement>("textbox")
      .filter((el) => el.tagName === "TEXTAREA")) {
      expect(
        field.maxLength < 0 || field.maxLength >= "𐐀".repeat(5000).length
      ).toBe(true);
    }
  });

  it("discards an unknown airport on the report page", async () => {
    loads.loadNewReport.mockResolvedValue(ok({ airport: "TGPY" }));
    const page = await NewReportPage({
      params,
      searchParams: Promise.resolve({ airport: "ZZZZ" }),
    });
    expect((page.props as { path: string }).path).toBe(
      "/gaa/security/reports/new"
    );
    await show(Promise.resolve(page));
    const select = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Airport",
    });
    expect(select.value).toBe("TGPY");
    expect(select.options).toHaveLength(3);
  });

  it("offers an officer a post, and nothing of a supervisor", async () => {
    loads.loadBoard.mockResolvedValue(
      ok({ ...can("duties.write"), board: board(), people: [] })
    );
    await open();
    expect(button("Take this post: Post A")).not.toBeNull();
    expect(button("Start the shift")).toBeNull();
    expect(screen.queryByText("Place somebody here")).toBeNull();
    expect(screen.queryByText("Posts and patrols")).toBeNull();
  });

  it("says who is there and offers to relieve them", async () => {
    loads.loadBoard.mockResolvedValue(
      ok({
        ...can("duties.write"),
        board: board({ posts: [post([duty(OTHER, "d-1")])] }),
        people: [],
      })
    );
    await open();
    expect(screen.getByText("Relieve Ben Example")).toBeDefined();
    const form = button("Take over the post")?.closest("form");
    const sent = new FormData(form ?? undefined);
    expect(sent.get("relieves")).toBe("d-1");
    expect(sent.get("shown")).toBe("TGPY");
    expect(screen.queryByText("Take Ben Example off this post")).toBeNull();
  });

  it("shows a retired post with its note and no take or place controls", async () => {
    loads.loadBoard.mockResolvedValue(
      ok({
        ...can("duties.write", "duties.assign"),
        board: board({
          posts: [
            {
              ...post([]),
              archived: true,
              note: { text: "For the next shift", written_at: AT },
            },
          ],
        }),
        people: [OTHER],
      })
    );
    await open();
    expect(screen.getByText("Out of use.")).toBeDefined();
    expect(
      screen.getByText("For the next shift", { exact: false })
    ).toBeDefined();
    expect(button("Take this post: Post A")).toBeNull();
    expect(screen.queryByText("Place somebody here")).toBeNull();
  });

  it("puts the own post and round first", async () => {
    loads.loadBoard.mockResolvedValue(
      ok({
        ...can("duties.write"),
        board: board({
          my_round_id: "r-9",
          posts: [post([duty(ME, "d-1")])],
        }),
        people: [],
      })
    );
    await open();
    expect(screen.getAllByRole("heading", { level: 2 })[0]?.textContent).toBe(
      "You"
    );
    expect(
      screen
        .getByRole("link", { name: "Go on with your round" })
        .getAttribute("href")
    ).toBe("/gaa/security/rounds/r-9");
  });

  it("warns that nobody accepted the last handover, and still starts a shift", async () => {
    loads.loadBoard.mockResolvedValue(
      ok({
        ...can("shifts.start"),
        board: board({ handover: shift() }),
        people: [],
      })
    );
    await open();
    expect(screen.getByText(NOBODY)).toBeDefined();
    expect(button("Start the shift")).not.toBeNull();
  });

  it("shows a supervisor who is walking, with a way to the round", async () => {
    loads.loadBoard.mockResolvedValue(
      ok({
        ...can("duties.assign"),
        board: board(),
        people: [],
        walking: [
          {
            id: "r-7",
            officer: OTHER,
            patrol_name: "Patrol A",
            started_at: AT,
          },
        ],
      })
    );
    await open();
    expect(
      screen
        .getByRole("link", { name: "Open this round: Patrol A, Ben Example" })
        .getAttribute("href")
    ).toBe("/gaa/security/rounds/r-7");
  });

  it("says so when the product or the role is missing", async () => {
    loads.loadBoard.mockResolvedValue({ kind: "no-access" });
    await open();
    expect(screen.getByRole("alert").textContent).toMatch(NO_ANSWER);
  });
});

it("says who has no airport yet, and still offers a report", async () => {
  loads.loadBoard.mockResolvedValue(
    ok({
      ...can("reports.write"),
      board: { ...board(), airport: null, airports: [], no_airport: true },
      people: [],
    })
  );
  await show(SecurityPage({ params, searchParams: none }));
  expect(screen.getByText(NO_AIRPORT)).toBeDefined();
  expect(screen.getByRole("link", { name: "Write a report" })).toBeDefined();
});

describe("a round", () => {
  const round = (extra: object = {}) => ({
    airport: "TGPY",
    finished_at: null,
    finished_by: null,
    officer: ME,
    patrol_name: "Patrol A",
    points: [
      { checked_at: AT, id: "a", name: "Point 1", position: 1, result: "ok" },
      { checked_at: null, id: "b", name: "Point 2", position: 2, result: null },
    ],
    points_checked: 1,
    points_total: 2,
    started_at: AT,
    stopped_reason: null,
    ...extra,
  });
  const open = async (extra: object = {}) => {
    loads.loadRound.mockResolvedValue(
      ok({ ...can("rounds.write"), round: round(extra) })
    );
    await show(RoundPage({ params }));
  };

  it("needs a reason to stop while a point is not checked", async () => {
    await open();
    expect(screen.getByText(STOP)).toBeDefined();
    expect(button("Finish the round")).toBeNull();
    expect(button("In order: Point 2")).not.toBeNull();
    expect(button("In order: Point 1")).toBeNull();
  });

  it("is read only for another person, and once it is finished", async () => {
    await open({ officer: OTHER });
    expect(screen.queryAllByRole("button")).toEqual([]);
    cleanup();
    await open({ finished_at: AT });
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});

describe("the round of somebody who cannot end it", () => {
  const theirs = {
    airport: "TGPY",
    finished_at: null as string | null,
    finished_by: null as object | null,
    officer: OTHER,
    patrol_name: "Patrol A",
    points: [
      { checked_at: null, id: "b", name: "Point 1", position: 1, result: null },
    ],
    points_checked: 0,
    points_total: 1,
    started_at: AT,
    stopped_reason: null as string | null,
  };

  it("is ended by a supervisor with a reason, who checks no point", async () => {
    loads.loadRound.mockResolvedValue(
      ok({ ...can("rounds.write", "duties.assign"), round: theirs })
    );
    await show(RoundPage({ params }));
    expect(screen.getByText("End the round of Ben Example")).toBeDefined();
    expect(screen.getByText(WHY)).toBeDefined();
    expect(screen.queryAllByRole("button")).toHaveLength(1);
    expect(button("End the round")?.closest("form")?.action).toContain(
      "/api/org/gaa/security/rounds/r-1/finish"
    );
  });

  it("says who ended it", async () => {
    loads.loadRound.mockResolvedValue(
      ok({
        round: {
          ...theirs,
          finished_at: AT,
          finished_by: ME,
          stopped_reason: "Not here any more",
        },
      })
    );
    await show(RoundPage({ params }));
    expect(screen.getByText(ENDED_BY)).toBeDefined();
  });
});

describe("two people", () => {
  const report = {
    action_taken: null,
    airport: "TGPY",
    closed_alone: null,
    closed_at: null,
    closed_by: null,
    created_at: AT,
    happened_at: AT,
    id: "r-1",
    in_charge: true,
    incident_id: null,
    incident_title: null,
    kind: "threat",
    notes: [],
    outcome: null,
    place: "Hall",
    reference: "SEC-2026-0001",
    reported_by: ME,
    text: "Words",
  };

  it("wraps unbroken report text inside the facts grid", async () => {
    const text = "x".repeat(5000);
    loads.loadReport.mockResolvedValue(ok({ report: { ...report, text } }));
    await show(ReportPage({ params, searchParams: none }));
    expect(screen.getByText(text).classList.contains("wrap-anywhere")).toBe(
      true
    );
  });

  it("offers older open incidents and lets the reader select number 51", async () => {
    const all = Array.from({ length: 51 }, (_, i) => ({
      id: `inc_${i.toString(16).padStart(16, "0")}`,
      title: `Example ${i + 1}`,
    }));
    loads.loadReport.mockImplementation((_token, _org, _id, page = 1) =>
      ok({
        ...can("reports.link"),
        report,
        incidents: {
          count: 51,
          page,
          size: 50,
          total_pages: 2,
          data: all.slice((page - 1) * 50, page * 50),
        },
      })
    );
    await show(ReportPage({ params, searchParams: none }));
    expect(screen.getByText("Page 1 of 2 (51 open incidents)")).toBeDefined();
    const older = screen.getByText("Older incidents").getAttribute("href");
    expect(older).toBe("?page=2#incidents");
    cleanup();
    await show(
      ReportPage({ params, searchParams: Promise.resolve({ page: "2" }) })
    );
    const option = screen.getByText<HTMLOptionElement>("Example 51");
    expect(option.value).toBe(all[50]?.id);
    expect(screen.getByText("Newer incidents").getAttribute("href")).toBe(
      "?page=1#incidents"
    );
  });

  it("shows the same notes and counts in the preview and saved handover", async () => {
    const summary = {
      patrols: [],
      posts: [
        {
          post_id: "a",
          name: "Post A",
          officers: [],
          note: "Something to report",
        },
      ],
      reports_open: 2,
      reports_written: 1,
    };
    for (const handed_over_at of [null, AT]) {
      loads.loadShift.mockResolvedValue(
        ok({
          ...can("shifts.handover"),
          shift: shift({ handed_over_at, summary }),
        })
      );
      await show(ShiftPage({ params }));
      expect(screen.getByText("Note: Something to report")).toBeDefined();
      expect(
        screen.getByText(
          "1 security report written in this shift. 2 security reports open at this airport."
        )
      ).toBeDefined();
      expect(Boolean(button("Hand the shift over"))).toBe(!handed_over_at);
      cleanup();
    }
  });

  it("accepts without a reason what somebody else handed over", async () => {
    loads.loadShift.mockResolvedValue(
      ok({ ...can("shifts.accept"), shift: shift() })
    );
    await show(ShiftPage({ params }));
    expect(button("I have read this and accept the handover")).not.toBeNull();
    expect(screen.queryByText(ALONE)).toBeNull();
  });

  it("asks for the reason to accept the own handover", async () => {
    loads.loadShift.mockResolvedValue(
      ok({
        ...can("shifts.accept"),
        shift: shift({ handed_over_by: ME }),
      })
    );
    await show(ShiftPage({ params }));
    expect(screen.getByText(ALONE)).toBeDefined();
  });

  it("asks for the reason to close the own report, and says when incidents cannot be read", async () => {
    loads.loadReport.mockResolvedValue(
      ok({ ...can("reports.close"), incidents: undefined, report })
    );
    await show(ReportPage({ params, searchParams: none }));
    expect(screen.getByText(ALONE)).toBeDefined();
    cleanup();
    loads.loadReport.mockResolvedValue(
      ok({
        ...can("reports.close"),
        incidents: undefined,
        report: { ...report, reported_by: OTHER },
      })
    );
    await show(ReportPage({ params, searchParams: none }));
    expect(screen.queryByText(ALONE)).toBeNull();
    expect(screen.queryByText(NOT_READ)).toBeNull();
    cleanup();
    loads.loadReport.mockResolvedValue(
      ok({ ...can("reports.link"), incidents: null, report })
    );
    await show(ReportPage({ params, searchParams: none }));
    expect(screen.getByText(NOT_READ)).toBeDefined();
  });

  it("does not offer to close the own report of another airport", async () => {
    loads.loadReport.mockResolvedValue(
      ok({
        ...can("reports.close"),
        incidents: undefined,
        report: { ...report, in_charge: false },
      })
    );
    await show(ReportPage({ params, searchParams: none }));
    expect(button("Close the report")).toBeNull();
  });
});
