import type { CaseDetail, CasePage } from "@barrelsgd/api-client";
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
  ME,
  OTHER,
} from "@/test/safety-fixtures";

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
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

import { SafetyCard } from "@/components/safety/now-card";
import IssuePage, { metadata } from "./[programme]/[id]/page";
import NewPage from "./new/page";
import ListPage from "./page";

let role: string;
let issues: CaseDetail[];
let broken: Set<string>;
let gridAnswer: () => Response;
let incidentAnswer: () => Response;

/** FastAPI gives pages; small here, so that a few issues need several. */
const PER_PAGE = 60;

const page = (data: CaseDetail[]): CasePage => ({
  count: data.length,
  data,
  page: 1,
  size: 100,
  total_pages: 1,
});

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
        role,
        status: "active",
      },
    ]);
  }
  if (path.endsWith("/risk-grid")) return gridAnswer();
  if (path.startsWith("/incidents/")) return incidentAnswer();
  if (path.endsWith("/contributing-factors")) return Response.json([]);
  if (path.endsWith("/cases")) {
    const status = url.searchParams.get("status");
    const at = Number(url.searchParams.get("page") ?? 1);
    const found = issues.filter((i) => i.status === status);
    return Response.json({
      ...page(found.slice((at - 1) * PER_PAGE, at * PER_PAGE)),
      count: found.length,
      page: at,
      total_pages: Math.max(1, Math.ceil(found.length / PER_PAGE)),
    });
  }
  const found = issues.find((i) => path === `/cases/org/safety/cases/${i.id}`);
  if (!found) return Response.json({ detail: "x" }, { status: 404 });
  return broken.has(found.id)
    ? Response.json({ detail: "x" }, { status: 500 })
    : Response.json(found);
}

beforeEach(() => {
  role = "member";
  issues = [];
  broken = new Set();
  gridAnswer = () => Response.json(aGrid());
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
  it("starts with my late action and links to it", async () => {
    issues = [
      anIssue({
        actions: [
          anAction({
            due_date: "2020-01-01",
            owner_user_id: ME,
            title: "Paint",
          }),
        ],
        status: "actions",
      }),
    ];
    await showList();
    const mine = screen.getByRole("region", { name: "Needs you first" });
    expect(
      within(mine).getByText("days late", { exact: false })
    ).toBeInTheDocument();
    expect(within(mine).getByRole("link", { name: "Paint" })).toHaveAttribute(
      "href",
      "/gaa/safety/safety/cas_1#caa_1"
    );
  });

  it("says the risk in words and finds by it", async () => {
    issues = [
      anIssue({
        id: "cas_1",
        risk_assessments: [aRisk({ band: "intolerable" })],
        title: "High one",
      }),
      anIssue({ id: "cas_2", title: "Unrated one" }),
    ];
    await showList({ level: "intolerable" });
    const list = screen.getByRole("list", { name: "Issues" });
    expect(within(list).getByText("Intolerable")).toBeInTheDocument();
    expect(within(list).queryByText("Unrated one")).toBeNull();
  });

  it("keeps an issue it could not read, and says what is unknown", async () => {
    issues = [anIssue()];
    broken.add("cas_1");
    await showList();
    expect(screen.getByRole("link", { name: "Faded stop line" })).toBeVisible();
    expect(
      screen.getByText("of 1 open issue could not be read", { exact: false })
    ).toBeVisible();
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
    gridAnswer = () => Response.json({ detail }, { status });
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

describe("more issues than are read in full", () => {
  beforeEach(() => {
    issues = Array.from({ length: 130 }, (_, i) =>
      anIssue({
        created_at: new Date(Date.UTC(2026, 10, 1, 0, 200 - i)).toISOString(),
        id: `cas_${i}`,
        title: `Issue ${i}`,
      })
    );
  });

  it("can still reach the last one, page by page", async () => {
    await showList({ page: "6" });
    expect(screen.getByRole("link", { name: "Issue 129" })).toBeVisible();
    expect(screen.getByText("Page 6 of 6")).toBeVisible();
    expect(
      screen.getByText("of 30 open issues could not be read", { exact: false })
    ).toBeVisible();
  });

  it("reads the issues with corrective actions before the new reports", async () => {
    issues.push(
      anIssue({
        actions: [anAction({ due_date: "2020-01-01", owner_user_id: ME })],
        id: "cas_late",
        status: "actions",
      })
    );
    await showList();
    const mine = screen.getByRole("region", { name: "Needs you first" });
    expect(within(mine).getByText("days late", { exact: false })).toBeVisible();
  });
});

describe("the Now card", () => {
  it("never says that nothing is late when it could not read everything", async () => {
    issues = [anIssue()];
    broken.add("cas_1");
    render(
      await SafetyCard({
        org: "gaa",
        session: { accessToken: "tok", userId: ME },
      })
    );
    expect(
      screen.getByText("of 1 open issue could not be read", { exact: false })
    ).toBeVisible();
    expect(
      screen.getByText("late actions not known", { exact: false })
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

  it("offers acceptance to somebody else, and says when the right is unknown", async () => {
    await showIssue(anIssue({ risk_assessments: [aRisk()] }));
    expect(button("Accept the risk")).toBeVisible();
    expect(
      screen.getByText("right to accept risks", { exact: false })
    ).toBeVisible();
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
    expect(saving).toHaveFocus();
    refuse(Response.json({ message: "Not now" }, { status: 409 }));
    expect(await screen.findByRole("alert")).toHaveFocus();
    expect(field.closest("[inert]")).toBeNull();
  });

  it("does not let the sender approve the investigation", async () => {
    const sent = (by: string) =>
      anIssue({
        investigation: anInvestigation({
          status: "submitted",
          submitted_by: by,
        }),
        status: "investigating",
      });
    await showIssue(sent(ME));
    expect(button("Approve the investigation")).toBeNull();
    cleanup();
    await showIssue(sent(OTHER));
    expect(button("Approve the investigation")).toBeVisible();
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
    });
  });
});

describe("the risk grid", () => {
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
