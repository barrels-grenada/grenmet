import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadBudget: vi.fn(),
  loadDeputy: vi.fn(),
  loadForm: vi.fn(),
  loadRequest: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
const budgetOn = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("@/lib/budget/switch", () => ({ budgetOn }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: vi.fn(),
}));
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
import { changeSchema } from "@/lib/budget/inputs";
import ChangePage from "./[id]/edit/page";
import RequestPage from "./[id]/page";
import DeputyPage from "./deputy/page";
import BudgetLayout from "./layout";
import AskPage from "./new/page";
import BudgetPage from "./page";

it("opens the budget layout only when Budget is on", async () => {
  const children = <p>Budget</p>;
  await expect(BudgetLayout({ children })).resolves.toBe(children);
  budgetOn.mockResolvedValueOnce(false);
  await expect(BudgetLayout({ children })).rejects.toThrow("not found");
});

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

it("keeps the lines of the substitute reason when only the amount changes", async () => {
  const reason = "Quote expired\nSame supplier";
  const draft = {
    ...request,
    basis: "substitute",
    can_edit: true,
    replaces_item: "Old printer",
    status: "draft",
    substitute_reason: reason,
  };
  loads.loadForm.mockResolvedValue(ok({ access, draft, lines: [] }));
  await show(ChangePage({ params }));
  fireEvent.change(
    screen.getByLabelText("Amount you ask for", { exact: false }),
    {
      target: { value: "1200.00" },
    }
  );
  const form = sent("Save the draft");
  expect(changeSchema.parse(form)).toMatchObject({
    requested_amount_minor: 120_000,
    substitute_reason: reason,
  });
  expect(
    changeSchema.parse({
      ...form,
      substitute_reason: String(form.substitute_reason).replaceAll(
        "\n",
        "\r\n"
      ),
    }).substitute_reason
  ).toBe(reason);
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

it("labels the difference from the entered amount on a request within budget", async () => {
  loads.loadRequest.mockResolvedValue(
    ok({
      ...request,
      balance_minor: 30_000,
      over_budget: false,
      requested_amount_minor: 70_000,
    })
  );
  await show(RequestPage({ params }));
  const label = screen.getByText("Difference from the entered budget amount");
  expect(label.nextElementSibling).toHaveTextContent("XCD 300.00");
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

it("shows a returned request as sent back, with the reason before the details and the steps", async () => {
  const back = {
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
  const draft = { ...request, can_submit: true, status: "draft" };
  loads.loadRequest.mockResolvedValue(ok({ ...draft, decisions: [back] }));
  await show(RequestPage({ params }));
  expect(screen.getByText("Sent back for changes")).toBeVisible();
  const send = screen.getByRole("button", { name: "Send the request" });
  const reason = screen.getByText("Ask for one printer");
  for (const later of [screen.getByText("Asked by"), send]) {
    expect(reason.compareDocumentPosition(later)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  }
});

it("says why a draft can only be cancelled", async () => {
  const draft = { ...request, can_cancel: true, status: "draft" };
  loads.loadRequest.mockResolvedValue(ok(draft));
  await show(RequestPage({ params }));
  expect(
    screen.getByText("You cannot change or send this draft", { exact: false })
  ).toBeVisible();
});

it("offers only the lists of the role, a page at a time", async () => {
  const list = {
    offered: { all: null, mine: null, waiting: 2 },
    page: { count: 51, data: [request], page: 1, size: 50 },
    show: "mine",
  };
  loads.loadBudget.mockResolvedValue(ok({ access, list }));
  const searchParams = Promise.resolve({ page: "0x2", show: "constructor" });
  await show(BudgetPage({ params, searchParams }));
  expect(loads.loadBudget).toHaveBeenCalledWith("tok", "gaa", undefined, 1);
  expect(
    screen.getAllByRole("option").map((option) => option.textContent)
  ).toEqual(["All you may read", "Your own requests", "Waiting for you (2)"]);
  expect(
    screen.getByRole("link", { name: "BUD-00007: Printer" })
  ).toHaveAttribute("href", "/gaa/budget/r-1");
  expect(screen.getByRole("link", { name: "Older" })).toHaveAttribute(
    "href",
    "/gaa/budget?show=mine&page=2"
  );
  expect(screen.queryByRole("link", { name: "The deputy" })).toBeNull();
});

it.each([
  { count: 0, last: 1, page: 2 },
  { count: 50, last: 1, page: 2 },
  { count: 51, last: 2, page: 5 },
])(
  "links page $page back to page $last with $count requests",
  async ({ count, last, page }) => {
    loads.loadBudget.mockResolvedValue(
      ok({
        access,
        list: {
          offered: { waiting: count },
          page: { count, data: [], page, size: 50 },
          show: "waiting",
        },
      })
    );
    const searchParams = Promise.resolve({
      page: String(page),
      show: "waiting",
    });
    await show(BudgetPage({ params, searchParams }));
    expect(
      screen.getByRole("link", { name: "Go to the last page" })
    ).toHaveAttribute("href", `/gaa/budget?show=waiting&page=${last}`);
  }
);

const deputy = {
  can_sign: false,
  name: "Cy Example",
  named_at: "2026-12-24T16:00:00Z",
  named_by_name: "Di Example",
  user_id: "u-7",
  waiting_count: 0,
  waiting_for_nobody_count: 1,
  waiting_for_other_count: 0,
};

it("names a deputy from the list, and chooses nobody beforehand", async () => {
  const people = [
    { department_name: "Example Unit", name: "Ed Example", user_id: "u-8" },
  ];
  loads.loadDeputy.mockResolvedValue(ok({ access, deputy, people }));
  await show(DeputyPage({ params }));
  expect(
    screen.getByText("This person cannot sign any more", { exact: false })
  ).toBeVisible();
  expect(
    screen.getByText("1 request waits until you name somebody who can sign.")
  ).toBeVisible();
  expect(sent("Name the deputy")).toMatchObject({
    replaces: "u-7",
    user_id: "",
  });
  expect(
    screen.getByRole("option", { name: "Ed Example, Example Unit" })
  ).toBeInTheDocument();
});

it("says what is needed when nobody can be named", async () => {
  const nobody = { ...deputy, name: null, user_id: null };
  loads.loadDeputy.mockResolvedValue(
    ok({ access, deputy: nobody, people: [] })
  );
  await show(DeputyPage({ params }));
  expect(screen.getByText("Nobody is named.")).toBeVisible();
  expect(
    screen.getByText("stores-budget-deputy", { exact: false })
  ).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});
