import type { CaseDetail, CaseWorkPublic } from "@barrelsgd/api-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aGrid,
  anAction,
  anInvestigation,
  anIssue,
  aRisk,
  EVERY_KEY,
  LATER,
  ME,
  OTHER,
} from "@/test/safety-fixtures";

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: vi.fn(),
}));
vi.mock("@/components/shell", () => ({
  Shell: ({ children, safety }: { children: ReactNode; safety?: boolean }) => (
    <main data-safety={String(Boolean(safety))}>{children}</main>
  ),
}));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({
      accessToken: "tok",
      email: "me@example.test",
      name: "Test Me",
      userId: ME,
    }),
}));

import { SafetyCard, SafetyCardWaiting } from "@/components/safety/now-card";
import IssuePage, { metadata } from "./[programme]/[id]/page";
import NewPage from "./new/page";
import ListPage from "./page";

const UNNAMED = "00000000-0000-4000-8000-000000000003";
const PEOPLE = [
  { can_open_issues: true, name: "Test Me", user_id: ME },
  { can_open_issues: false, name: "Test Person", user_id: OTHER },
  { can_open_issues: true, name: null, user_id: UNNAMED },
];
const NO_WORK: CaseWorkPublic = {
  late_actions: 0,
  open_cases: 0,
  waiting: 0,
  waiting_groups: [],
};

const CHECKED = /^I checked it/u;

let keys: string[];
let issues: CaseDetail[];
let work: CaseWorkPublic;
let accessAnswer: () => Response;
let workAnswer: () => Response;
let peopleAnswer: () => Response;
let incidentAnswer: () => Response;
/** The list reads that reached FastAPI. */
let asked: URLSearchParams[];

/** The part of FastAPI these pages read, with the data of one test. */
function api(address: string): Response {
  const url = new URL(address);
  const path = url.pathname.replace("/api/v1", "");
  if (path === "/organisations/mine") {
    return Response.json([
      {
        joined_at: "2026-12-20T12:00:00Z",
        membership_id: "m1",
        organisation: {
          id: "org-1",
          kind: "client",
          name: "Test Airport",
          slug: "gaa",
          status: "active",
        },
        role: "member",
        status: "active",
      },
    ]);
  }
  if (path.endsWith("/me")) return accessAnswer();
  if (path.endsWith("/work")) return workAnswer();
  if (path.endsWith("/members")) return peopleAnswer();
  if (path.endsWith("/risk-grid")) return Response.json(aGrid());
  if (path.startsWith("/incidents/")) return incidentAnswer();
  if (path.endsWith("/contributing-factors")) return Response.json([]);
  if (path.endsWith("/cases")) {
    asked.push(url.searchParams);
    const size = Number(url.searchParams.get("size"));
    const page = Number(url.searchParams.get("page"));
    return Response.json({
      count: issues.length,
      data: issues.slice((page - 1) * size, page * size),
      page,
      size,
      total_pages: Math.max(1, Math.ceil(issues.length / size)),
    });
  }
  const found = issues.find((i) => path === `/cases/org/safety/cases/${i.id}`);
  return found
    ? Response.json(found)
    : Response.json({ detail: "x" }, { status: 404 });
}

beforeEach(() => {
  keys = EVERY_KEY;
  issues = [];
  work = NO_WORK;
  asked = [];
  accessAnswer = () => Response.json({ permission_keys: keys });
  workAnswer = () => Response.json(work);
  peopleAnswer = () =>
    Response.json({ count: PEOPLE.length, data: PEOPLE, page: 1, size: 1000 });
  incidentAnswer = () => Response.json({ detail: "x" }, { status: 404 });
  vi.stubGlobal("fetch", (address: string) => Promise.resolve(api(address)));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function showList(query: Record<string, string> = {}) {
  render(
    await ListPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve(query),
    })
  );
}

async function showIssue(issue: CaseDetail) {
  issues = [issue];
  render(
    await IssuePage({
      params: Promise.resolve({
        id: issue.id,
        org: "gaa",
        programme: "safety",
      }),
    })
  );
}

const button = (name: string) => screen.queryByRole("button", { name });

describe("the list of issues", () => {
  it("gives issue title links a touch target below lg", async () => {
    issues = [anIssue()];
    await showList();
    const list = screen.getByRole("list", { name: "Issues" });
    const title = within(list).getByRole("link", { name: "Faded stop line" });
    expect(title).toHaveClass("inline-block", "max-lg:min-h-11");
  });

  it("sets the step and risk selects to base text below lg", async () => {
    await showList();
    const filters = screen.getByRole("form", { name: "Filter the issues" });
    expect(filters).toHaveClass(
      "max-lg:**:data-[slot=native-select]:text-base"
    );
    for (const name of ["Step", "Risk now"]) {
      expect(within(filters).getByRole("combobox", { name })).toHaveAttribute(
        "data-slot",
        "native-select"
      );
    }
  });

  it("starts with what waits for me and links to the place", async () => {
    const item = {
      action_id: null,
      action_title: null,
      case_id: "cas_1",
      due_date: null,
      reference: "SAF-2026-0001",
      title: "Faded stop line",
    };
    work = {
      late_actions: 1,
      open_cases: 1,
      waiting: 23,
      waiting_groups: [
        {
          count: 1,
          items: [
            {
              ...item,
              action_id: "caa_1",
              action_title: "Paint",
              due_date: "2026-12-01",
            },
          ],
          kind: "own_action",
        },
        { count: 0, items: [], kind: "returned" },
        { count: 22, items: [item], kind: "approve" },
      ],
    };
    await showList();
    const mine = screen.getByRole("region", { name: "Needs you first" });
    expect(within(mine).getByRole("link", { name: "Paint" })).toHaveAttribute(
      "href",
      "/gaa/safety/safety/cas_1#caa_1"
    );
    expect(
      within(mine).getByText("due 1 Dec 2026", { exact: false })
    ).toBeVisible();
    expect(
      within(mine)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent)
    ).toEqual([
      "Your corrective actions (1)",
      "Investigations to approve (22)",
    ]);
    expect(
      within(mine).getByText("The first 1 are shown", { exact: false })
    ).toBeVisible();
  });

  it("asks FastAPI for the order and the filter, and says the risk in words", async () => {
    issues = [
      anIssue({
        current_risk: { band: "intolerable", index: "4B" },
        next_due_date: "2026-12-01",
        overdue_actions: 2,
      }),
    ];
    await showList({ level: "intolerable" });
    expect(Object.fromEntries(asked[0] ?? [])).toEqual({
      open_only: "true",
      order: "urgent",
      page: "1",
      risk: "intolerable",
      size: "25",
    });
    const list = screen.getByRole("list", { name: "Issues" });
    expect(within(list).getByText("Intolerable")).toBeVisible();
    expect(within(list).getByText("2 actions late")).toBeVisible();
    expect(within(list).getByText("First due 1 Dec 2026")).toBeVisible();
  });

  it("still lists the issues when what waits for me cannot be read", async () => {
    issues = [anIssue()];
    workAnswer = () => Response.json({ detail: "x" }, { status: 500 });
    await showList();
    expect(screen.getByRole("link", { name: "Faded stop line" })).toBeVisible();
    expect(
      screen.getByText("What waits for you could not be loaded", {
        exact: false,
      })
    ).toBeVisible();
    expect(screen.queryByText("Nothing waits for you.")).toBeNull();
  });

  it("offers no report to somebody who only reads", async () => {
    keys = ["safety.cases.read"];
    await showList();
    expect(screen.queryByText("Report an issue")).toBeNull();
    expect(screen.getByText("No open safety issues.")).toBeVisible();
  });

  it.each([
    {
      detail: "This organisation is not entitled to this app",
      status: 403,
      words: "Safety is not switched on",
    },
    {
      detail: "Your role in this organisation does not allow this",
      status: 403,
      words: "You do not have access to safety issues",
    },
    { detail: "x", status: 500, words: "This page could not be loaded" },
  ])("tells '$words' apart", async ({ detail, status, words }) => {
    accessAnswer = () => Response.json({ detail }, { status });
    await showList();
    expect(screen.getByRole("heading", { name: words })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveAttribute(
      "data-safety",
      String(status === 500)
    );
  });

  it("invites a first report when there is nothing", async () => {
    await showList();
    expect(
      screen.getByText("No open safety issues", { exact: false })
    ).toBeVisible();
    expect(screen.getByText("Nothing waits for you.")).toBeVisible();
  });
});

describe("two hundred issues", () => {
  beforeEach(() => {
    issues = Array.from({ length: 200 }, (_, i) =>
      anIssue({ id: `cas_${i}`, title: `Issue ${i}` })
    );
  });

  it("reads one page of them", async () => {
    await showList({ page: "8" });
    expect(screen.getByRole("link", { name: "Issue 199" })).toBeVisible();
    expect(screen.getByText("Page 8 of 8")).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  it("shows the last page when the asked one is gone", async () => {
    await showList({ page: "50" });
    expect(screen.getByRole("link", { name: "Issue 199" })).toBeVisible();
    expect(screen.getByText("Page 8 of 8")).toBeVisible();
  });
});

describe("the Now card", () => {
  const show = async () =>
    render(await SafetyCard({ accessToken: "tok", org: "gaa" }));

  it("gives the safety link a touch target while loading and once loaded", async () => {
    const link = () =>
      screen.getByRole("link", { name: "Open the safety issues" });
    const pending = render(<SafetyCardWaiting org="gaa" />);
    expect(link()).toHaveClass("inline-block", "max-lg:min-h-11");
    pending.unmount();
    await show();
    expect(link()).toHaveClass("inline-block", "max-lg:min-h-11");
  });

  it("counts what FastAPI counted", async () => {
    work = { ...NO_WORK, late_actions: 1, open_cases: 12 };
    await show();
    expect(screen.getByText("12 open, 1 action late")).toBeVisible();
    expect(screen.getByText("Nothing waits for you.")).toBeVisible();
  });

  it("never says that nothing waits when it could not read it", async () => {
    workAnswer = () => Response.json({ detail: "x" }, { status: 500 });
    await show();
    expect(
      screen.getByText("The safety issues could not be loaded", {
        exact: false,
      })
    ).toBeVisible();
    expect(screen.queryByText("Nothing waits for you.")).toBeNull();
  });
});

describe("one issue", () => {
  it("keeps the issue's title out of the browser title", () => {
    expect(metadata.title).toBe("Safety issue");
  });

  it("says where it stands", async () => {
    await showIssue(anIssue({ status: "assessing" }));
    expect(
      screen.getByText("Step 2 of 6: Risk assessment", { exact: false })
    ).toBeVisible();
    expect(screen.getByText("Risk assessment").closest("li")).toHaveAttribute(
      "aria-current",
      "step"
    );
  });

  it("does not let the person who assessed the risk accept it", async () => {
    await showIssue(
      anIssue({ risk_assessments: [aRisk({ assessed_by: ME })] })
    );
    expect(button("Accept the risk")).toBeNull();
    expect(
      screen.getByText("somebody else must decide", { exact: false })
    ).toBeVisible();
  });

  it("offers acceptance only with the right to accept", async () => {
    await showIssue(anIssue({ risk_assessments: [aRisk()] }));
    expect(button("Accept the risk")).toBeVisible();
    cleanup();
    keys = EVERY_KEY.filter((k) => k !== "safety.risk.accept");
    await showIssue(anIssue({ risk_assessments: [aRisk()] }));
    expect(button("Accept the risk")).toBeNull();
    expect(
      screen.getByText("Somebody with the right to accept risks", {
        exact: false,
      })
    ).toBeVisible();
  });

  it("asks nobody to accept a risk from before the issue was opened again", async () => {
    await showIssue(
      anIssue({
        reopened_at: LATER,
        risk_assessments: [aRisk()],
        status: "assessing",
      })
    );
    expect(button("Accept the risk")).toBeNull();
    expect(
      screen.getByText("The issue was opened again after the last assessment", {
        exact: false,
      })
    ).toBeVisible();
  });

  it("gives somebody who only reads no button at all", async () => {
    keys = ["safety.cases.read"];
    for (const status of [
      "reported",
      "assessing",
      "investigating",
      "actions",
      "monitoring",
      "closed",
    ] as const) {
      await showIssue(
        anIssue({
          actions: [anAction(), anAction({ id: "caa_2", status: "done" })],
          investigation: anInvestigation(),
          risk_assessments: [aRisk()],
          status,
        })
      );
      expect(screen.queryAllByRole("button")).toEqual([]);
      expect(
        screen.getByText("You can read this issue.", { exact: false })
      ).toBeVisible();
      cleanup();
    }
  });

  it("offers the check of a done action only when FastAPI says so", async () => {
    const done = (over: Parameters<typeof anAction>[0]) =>
      anIssue({
        actions: [anAction({ status: "done", ...over })],
        status: "actions",
      });
    const check = () => screen.queryByRole("button", { name: CHECKED });
    await showIssue(
      done({ can_verify: true, done_by: OTHER, done_by_name: "Test Person" })
    );
    expect(check()).toBeVisible();
    cleanup();
    await showIssue(done({ done_by: ME }));
    expect(check()).toBeNull();
    expect(
      screen.getByText("You did this action", { exact: false })
    ).toBeVisible();
    cleanup();
    await showIssue(done({}));
    expect(
      screen.getByText("It is not recorded who marked", { exact: false })
    ).toBeVisible();
  });

  it("says who can be chosen, and who cannot", async () => {
    await showIssue(anIssue({ status: "actions" }));
    const choice = screen.getByLabelText("Person responsible");
    expect(
      within(choice)
        .getAllByRole("option")
        .map((o) => o.textContent)
    ).toEqual([
      "Choose a person",
      "Test Me",
      "Test Person (cannot open safety issues)",
    ]);
    expect(
      screen.getByText("1 member has no name", { exact: false })
    ).toBeInTheDocument();
  });

  it("still lets an action be given when the people cannot be read", async () => {
    peopleAnswer = () => Response.json({ detail: "x" }, { status: 500 });
    await showIssue(anIssue({ status: "actions" }));
    expect(
      screen.getByText("The list of people could not be loaded", {
        exact: false,
      })
    ).toBeInTheDocument();
    expect(
      within(screen.getByLabelText("Person responsible")).getByRole("option", {
        name: "Test Me",
      })
    ).toBeInTheDocument();
  });

  it("offers no acceptance of an intolerable risk", async () => {
    await showIssue(
      anIssue({ risk_assessments: [aRisk({ band: "intolerable" })] })
    );
    expect(button("Accept the risk")).toBeNull();
    expect(screen.getByText("Nobody can accept this risk.")).toBeVisible();
  });

  it("offers to change an action only while it is open", async () => {
    const change = "Change the action, the person or the date";
    await showIssue(anIssue({ actions: [anAction()], status: "actions" }));
    expect(screen.getByText(change)).toBeInTheDocument();
    cleanup();
    await showIssue(
      anIssue({ actions: [anAction({ status: "done" })], status: "actions" })
    );
    expect(screen.queryByText(change)).toBeNull();
  });

  it("locks the fields while a slow save runs, and keeps the focus", async () => {
    await showIssue(anIssue({ status: "investigating" }));
    const field = screen.getByLabelText("What happened", {
      exact: false,
      selector: "#inv-happened",
    });
    let refuse: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      () =>
        new Promise<Response>((resolve) => {
          refuse = resolve;
        })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save what happened" }));
    const saving = await screen.findByText("Saving…");
    expect(field.closest("[inert]")).not.toBeNull();
    // The focus follows a moment later.
    await waitFor(() => expect(saving).toHaveFocus());
    refuse(Response.json({ message: "Not now" }, { status: 409 }));
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert).toHaveFocus());
    expect(field.closest("[inert]")).toBeNull();
  });

  it("offers approval only to somebody FastAPI lets decide", async () => {
    const sent = (over: Parameters<typeof anInvestigation>[0]) =>
      anIssue({
        investigation: anInvestigation({
          status: "submitted",
          submitted_by: OTHER,
          ...over,
        }),
        status: "investigating",
      });
    await showIssue(sent({ can_decide: true }));
    expect(button("Approve the investigation")).toBeVisible();
    cleanup();
    await showIssue(sent({}));
    expect(button("Approve the investigation")).toBeNull();
    expect(
      screen.getByText("You wrote or changed part", { exact: false })
    ).toBeVisible();
    cleanup();
    await showIssue(sent({ submitted_by: ME }));
    expect(
      screen.getByText("You sent this investigation", { exact: false })
    ).toBeVisible();
  });

  it("offers to send only a complete investigation", async () => {
    await showIssue(anIssue({ status: "investigating" }));
    expect(button("Send for approval")).toBeNull();
    expect(
      screen.getByText("what happened, at least one why", { exact: false })
    ).toBeVisible();
    cleanup();
    await showIssue(
      anIssue({ investigation: anInvestigation(), status: "investigating" })
    );
    expect(button("Send for approval")).toBeVisible();
  });

  it("sends nothing for approval while a part has text that is not saved", async () => {
    await showIssue(
      anIssue({ investigation: anInvestigation(), status: "investigating" })
    );
    const post = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(Response.json({ message: "Not now" }, { status: 409 }))
      );
    vi.stubGlobal("fetch", post);
    const send = screen.getByRole("button", { name: "Send for approval" });
    fireEvent.click(send);
    expect(await screen.findByText("Not now")).toBeVisible();
    expect(post).toHaveBeenCalledOnce();
    const field = document.querySelector("#root-cause") as HTMLElement;
    fireEvent.input(field, { target: { value: "A corrected cause" } });
    fireEvent.click(send);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "text that is not saved"
      )
    );
    expect(post).toHaveBeenCalledOnce();
    expect(field).toHaveValue("A corrected cause");
  });

  it("locks a closed issue: only opening it again is left", async () => {
    await showIssue(
      anIssue({
        actions: [anAction({ status: "verified" })],
        closed_at: "2026-12-21T00:00:00Z",
        risk_assessments: [aRisk({ band: "acceptable" })],
        status: "closed",
      })
    );
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Open the issue again",
    ]);
  });

  it("keeps the typed text and says why when a save is refused", async () => {
    await showIssue(anIssue({ status: "investigating" }));
    const field = screen.getByLabelText("What happened", {
      exact: false,
      selector: "#inv-happened",
    });
    fireEvent.input(field, { target: { value: "My account" } });
    const calls: RequestInit[] = [];
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
      calls.push(init);
      return Promise.resolve(
        Response.json(
          { kind: "conflict", message: "Somebody else changed this" },
          { status: 409 }
        )
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Save what happened" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Somebody else changed this");
    expect(field).toHaveValue("My account");
    await waitFor(() => expect(alert).toHaveFocus());
    expect(JSON.parse(String(calls[0]?.body))).toMatchObject({
      seen: expect.any(String),
      what_happened: "My account",
      writer: ME,
    });
  });

  it("shows their change beside mine, and the next save says it was seen", async () => {
    await showIssue(anIssue({ status: "investigating" }));
    const bodies: { seen: string }[] = [];
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Promise.resolve(
        Response.json(
          {
            again: {
              now: [{ label: "What happened", text: "Their words" }],
              seen: "their-print",
            },
            kind: "conflict",
            message: "Somebody else changed this",
          },
          { status: 409 }
        )
      );
    });
    const save = screen.getByRole("button", { name: "Save what happened" });
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Their words");
    fireEvent.click(save);
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[0]?.seen).not.toBe("their-print");
    expect(bodies[1]?.seen).toBe("their-print");
  });
});

describe("the risk grid", () => {
  it("becomes the new one when it changed, and keeps the square", async () => {
    await showIssue(anIssue({ status: "assessing" }));
    const square = () =>
      screen.getByRole("radio", { name: (name) => name.startsWith("4B.") });
    fireEvent.click(square());
    const grid = aGrid();
    grid.cells["4B"] = "acceptable";
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        Response.json(
          { again: { grid }, kind: "conflict", message: "The grid changed" },
          { status: 409 }
        )
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Record the risk" }));
    await screen.findByRole("alert");
    expect(square()).toBeChecked();
    expect(square()).toHaveAttribute("value", "4B.acceptable");
    expect(screen.getByText("4B, acceptable.")).toBeVisible();
  });

  it("leaves the picture out when the square has another level today", async () => {
    await showIssue(
      anIssue({ risk_assessments: [aRisk({ band: "acceptable" })] })
    );
    expect(
      screen.getByText("The risk grid has changed since", { exact: false })
    ).toBeVisible();
    expect(
      screen.queryByRole("table", {
        name: "The risk on the grid, before and after the measures",
      })
    ).toBeNull();
  });

  it("is one group of named squares that the arrows walk through", async () => {
    await showIssue(anIssue({ status: "assessing" }));
    const square = (index: string) =>
      screen.getByRole("radio", { name: (name) => name.startsWith(index) });
    const start = square("4B.");
    expect(start).toHaveAccessibleName(
      "4B. Likelihood 4, Occasional. Severity B, Hazardous. Intolerable."
    );
    start.focus();
    fireEvent.click(start);
    fireEvent.keyDown(start, { key: "ArrowDown" });
    expect(square("3B.")).toBeChecked();
    expect(square("3B.")).toHaveFocus();
    fireEvent.keyDown(square("3B."), { key: "ArrowLeft" });
    fireEvent.keyDown(square("3A."), { key: "ArrowLeft" });
    expect(square("3A.")).toBeChecked();
    expect(screen.getByText("3A, intolerable.")).toBeVisible();
  });
});

describe("a new issue", () => {
  it("copies nothing from the incident until the person asks for it", async () => {
    const at = "2026-12-20T12:00:00Z";
    incidentAnswer = () =>
      Response.json({
        category_id: null,
        checks: [],
        closed_at: null,
        closed_by: null,
        created_at: at,
        exercise: false,
        id: "inc_1",
        location: "Stand 2",
        notes: [],
        occurred_at: at,
        opened_at: at,
        reference: "INC-1",
        reported_by: OTHER,
        reported_by_name: null,
        status: "open",
        summary: null,
        timeline: [],
        title: "Debris",
        updated_at: at,
      });
    render(
      await NewPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({ incident: "inc_1" }),
      })
    );
    const title = screen.getByLabelText("Short title");
    expect(title).toHaveValue("");
    expect(document.querySelector("#new-location")).toHaveValue("");
    expect(document.querySelector("#new-occurred")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Use this title" }));
    expect(title).toHaveValue("Debris");
    expect(title).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Use this time" }));
    expect(document.querySelector("#new-occurred")).toHaveValue(
      "2026-12-20T08:00"
    );
  });

  it("has no form for somebody who only reads", async () => {
    keys = ["safety.cases.read"];
    render(
      await NewPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(
      screen.getByRole("heading", {
        name: "You cannot report a safety issue here",
      })
    ).toBeVisible();
    expect(screen.queryByLabelText("Short title")).toBeNull();
  });

  it("can be sent again after a lost answer, as the same issue", async () => {
    render(
      await NewPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    const sent: { request: string }[] = [];
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Promise.resolve(
        Response.json({ kind: "unsure", message: "x" }, { status: 502 })
      );
    });
    const press = screen.getByRole("button", { name: "Report the issue" });
    fireEvent.input(document.querySelector("#new-title") as HTMLElement, {
      target: { value: "Debris" },
    });
    fireEvent.click(press);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "less than 24 hours old, send it again without changing it"
    );
    fireEvent.click(press);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]?.request).toHaveLength(36);
    expect(sent[1]?.request).toBe(sent[0]?.request);
  });

  it("warns that it is not private", async () => {
    render(
      await NewPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(
      screen.getByText("sees that you reported it", { exact: false })
    ).toBeVisible();
    expect(screen.getByLabelText("Short title")).toBeRequired();
  });
});
