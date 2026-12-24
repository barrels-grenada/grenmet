import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadBudget: vi.fn(),
  loadForm: vi.fn(),
  loadRequest: vi.fn(),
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
vi.mock("@/lib/budget/data", () => loads);

import { ReportFrame } from "@/components/report-frame";
import ChangePage from "./[id]/edit/page";
import RequestPage from "./[id]/page";
import AskPage from "./new/page";
import BudgetPage from "./page";

const NOBODY = /^Nobody can take the next step now/u;
const DEPARTMENT = /^Department: Example Unit/u;

async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}
const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});
const params = Promise.resolve({ id: "r-1", org: "gaa" });
const access = {
  budget_steps_held: [],
  can_read_budget_requests: true,
  can_receive_budget_requests: false,
  can_write_budget_requests: true,
  department_name: "Example Unit",
  organisation_id: "org_1",
};
const request = {
  balance_minor: -5000,
  basis: "budgeted",
  budget_line: "Line 4",
  budget_year: 2027,
  budgeted_amount_minor: 100_000,
  can_cancel: false,
  can_decide: false,
  can_edit: false,
  can_receive: false,
  can_submit: false,
  currency: "XCD",
  decisions: [],
  department_name: "Example Unit",
  details: null,
  general_by_deputy: false,
  id: "r-1",
  item: "Printer",
  nobody_can_sign: false,
  over_budget: true,
  received_at: null,
  reference: "BUD-00007",
  requested_amount_minor: 105_000,
  requester_name: "Ada Example",
  revision: 3,
  round: 2,
  status: "waiting_director",
  steps: [
    {
      decided_at: "2026-12-24T16:00:00Z",
      decided_by_name: "Bo Example",
      note: "Fine",
      state: "approved",
      step: "manager",
    },
    { state: "waiting", step: "director" },
    { state: "pending", step: "general" },
  ],
  submitted_at: "2026-12-24T15:00:00Z",
  waiting_for_deputy: false,
};
const sent = (name: string) =>
  Object.fromEntries(
    new FormData(
      screen.getByRole("button", { name }).closest("form") ?? undefined
    )
  );

afterEach(cleanup);

it("fills in what is known, says from where, and never an amount", async () => {
  loads.loadForm.mockResolvedValue(
    ok({ access, draft: null, lines: ["Line 4", "Line 4"] })
  );
  await show(AskPage({ params }));
  expect(screen.getByText(DEPARTMENT)).toBeVisible();
  expect(sent("Save the draft")).toMatchObject({
    basis: "",
    budgeted: "",
    currency: "XCD",
    item: "",
    request: expect.any(String),
    requested: "",
  });
});

it("changes a draft with the version it was read at", async () => {
  const draft = { ...request, can_edit: true, status: "draft" };
  loads.loadForm.mockResolvedValue(ok({ access, draft, lines: [] }));
  await show(ChangePage({ params }));
  expect(sent("Save the draft")).toMatchObject({
    budgeted: "1000.00",
    requested: "1050.00",
    revision: "3",
    round: "2",
  });
  cleanup();
  loads.loadForm.mockResolvedValue(ok({ access, draft: request, lines: [] }));
  await show(ChangePage({ params }));
  expect(screen.queryByRole("button")).toBeNull();
});

it("offers a decision only where FastAPI lets this person decide", async () => {
  loads.loadRequest.mockResolvedValue(ok(request));
  await show(RequestPage({ params }));
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("Over the budget by")).toBeVisible();
  cleanup();
  loads.loadRequest.mockResolvedValue(ok({ ...request, can_decide: true }));
  await show(RequestPage({ params }));
  expect(sent("Approve")).toMatchObject({ round: "2", step: "director" });
  for (const reason of ["Reason", "What has to change"]) {
    expect(screen.getByLabelText(reason)).toBeRequired();
  }
});

it("waits for nobody after a refusal", async () => {
  loads.loadRequest.mockResolvedValue(ok({ ...request, status: "rejected" }));
  await show(RequestPage({ params }));
  expect(screen.queryByText("Not yet")).toBeNull();
  expect(screen.getAllByText("Not asked any more")).toHaveLength(2);
});

it("says when nobody can sign, and keeps the decisions of before a change", async () => {
  const before = {
    by_deputy: false,
    currency: "XCD",
    decided_at: "2026-12-23T16:00:00Z",
    decided_by_name: "Bo Example",
    decision: "returned",
    id: "d-1",
    note: "Ask for one printer",
    requested_amount_minor: 210_000,
    round: 1,
    step: "manager",
  };
  const now = { ...before, id: "d-2", note: "Fine now", round: 2 };
  loads.loadRequest.mockResolvedValue(
    ok({ ...request, decisions: [before, now], nobody_can_sign: true })
  );
  await show(RequestPage({ params }));
  expect(screen.getByText(NOBODY)).toBeVisible();
  expect(screen.getByText("Ask for one printer")).toBeVisible();
  // The present round stands in the steps already.
  expect(screen.queryByText("Fine now")).toBeNull();
});

it("offers only the lists of the role", async () => {
  loads.loadBudget.mockResolvedValue(
    ok({
      access,
      decides: false,
      page: { count: 1, data: [request] },
      show: "mine",
    })
  );
  const searchParams = Promise.resolve({ show: "constructor" });
  await show(BudgetPage({ params, searchParams }));
  expect(loads.loadBudget).toHaveBeenCalledWith("tok", "gaa", undefined);
  expect(
    screen.getAllByRole("option").map((option) => option.textContent)
  ).toEqual(["Your own requests", "All you may read"]);
  expect(
    screen.getByRole("link", { name: "BUD-00007: Printer" })
  ).toHaveAttribute("href", "/gaa/budget/r-1");
});
