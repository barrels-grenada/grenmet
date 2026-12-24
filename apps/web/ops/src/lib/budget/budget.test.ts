import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  storesApproveBudgetRequest: vi.fn(),
  storesCreateBudgetRequest: vi.fn(),
  storesGetAccess: vi.fn(),
  storesListBudgetRequests: vi.fn(),
  storesReturnBudgetRequest: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<typeof import("@barrelsgd/api-client")>()),
  ...api,
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  orgRequest: (
    _token: string,
    _org: string,
    _schema: unknown,
    operation: (client: unknown) => Promise<unknown>
  ) => operation({}),
}));
const work = vi.hoisted(
  () =>
    (_token: string, _slug: string, ...rest: unknown[]) =>
      (rest.at(-1) as (org: string) => Promise<unknown>)("org_1")
);
vi.mock("@/lib/org-calls", () => ({ load: work, write: work }));

import { approve, ask, giveBack, loadBudget } from "@/lib/budget/data";
import {
  approveSchema,
  askSchema,
  changeSchema,
  reasonSchema,
} from "@/lib/budget/inputs";
import { BUDGET_PAGE, budgetFormPage } from "@/lib/budget/pages";
import { money, typedAmount } from "@/lib/budget/words";

const ID = "00000000-0000-4000-8000-0000000000aa";
const answers = (value: unknown) => ({ unwrap: () => Promise.resolve(value) });
const said = (result: { error?: { issues: { message: string }[] } }) =>
  result.error?.issues[0]?.message;
const access = {
  budget_steps_held: [],
  can_read_budget_requests: true,
  can_receive_budget_requests: false,
  is_budget_deputy: false,
  organisation_id: "org_1",
};
const form = {
  basis: "budgeted",
  budget_line: "",
  budget_year: "2027",
  budgeted: "1,200.50",
  currency: "XCD",
  details: "",
  item: " Printer ",
  replaces_item: "",
  request: ID,
  requested: "1150.1",
  substitute_reason: "",
};
const body = {
  basis: "budgeted",
  budget_line: null,
  budget_year: 2027,
  budgeted_amount_minor: 120_050,
  currency: "XCD",
  details: null,
  item: "Printer",
  replaces_item: null,
  requested_amount_minor: 115_010,
  substitute_reason: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  api.storesGetAccess.mockReturnValue(answers(access));
  api.storesListBudgetRequests.mockReturnValue(answers({ count: 0, data: [] }));
  api.storesCreateBudgetRequest.mockReturnValue(answers({ id: ID }));
  api.storesApproveBudgetRequest.mockReturnValue(answers({ id: ID }));
  api.storesReturnBudgetRequest.mockReturnValue(answers({ id: ID }));
});

describe("the addresses", () => {
  it("leads each form back to its page, where the outcome shows", () => {
    for (const [route, page] of [
      ["budget/register/ask", "/gaa/budget/new"],
      [`budget/${ID}/change`, `/gaa/budget/${ID}/edit`],
      [`budget/${ID}/approve`, `/gaa/budget/${ID}`],
    ] as const) {
      expect(budgetFormPage("gaa", route)).toBe(page);
      expect(BUDGET_PAGE.test(page)).toBe(true);
    }
    expect(budgetFormPage("gaa", `budget/${ID}/constructor`)).toBeNull();
  });
});

describe("the forms", () => {
  it("turns typed money into cents exactly", () => {
    expect(askSchema.parse(form)).toEqual({ ...body, request: ID });
    const cents = (requested: string) =>
      askSchema.parse({ ...form, requested }).requested_amount_minor;
    expect(cents("1.15")).toBe(115);
    expect(cents("0.29")).toBe(29);
    expect(cents("999999999.99")).toBe(99_999_999_999);
    expect(typedAmount(115_010)).toBe("1150.10");
    expect(money(115_010, "XCD")).toBe("XCD 1,150.10");
  });

  it("refuses an amount that can be read in two ways", () => {
    for (const requested of ["", "1.234", "-5", "1e5", "ten", "1.200,50"]) {
      expect(said(askSchema.safeParse({ ...form, requested }))).toBe(
        "Write the amount like 1200.50"
      );
    }
    // The first group after the comma could be cents.
    expect(said(askSchema.safeParse({ ...form, requested: "12,50" }))).toBe(
      "Write the amount like 1200.50"
    );
    expect(said(askSchema.safeParse({ ...form, requested: "0" }))).toBe(
      "The amount you ask for must be more than nothing"
    );
  });

  it("needs the item and the reason for a substitute, and nothing filled in", () => {
    const other = { ...form, basis: "substitute", replaces_item: "Desk" };
    expect(said(askSchema.safeParse(other))).toBe(
      "Say which item it takes the place of, and why"
    );
    expect(
      askSchema.safeParse({ ...other, substitute_reason: "Broken" }).success
    ).toBe(true);
    expect(said(askSchema.safeParse({ ...form, basis: "" }))).toBe(
      "Choose whether the budget has this item"
    );
  });

  it("needs what the person saw, and a reason to refuse", () => {
    expect(changeSchema.safeParse(form).success).toBe(false);
    const step = { note: " ", round: "2", step: "director" };
    expect(approveSchema.parse(step)).toEqual({
      note: null,
      round: 2,
      step: "director",
    });
    expect(said(reasonSchema.safeParse(step))).toBe("Give the reason");
  });
});

describe("the calls", () => {
  it("asks once, with the id of the form as the key", async () => {
    expect(
      await ask("t1", "gaa", "register", askSchema.parse(form))
    ).toMatchObject({ kind: "ok", to: `/gaa/budget/${ID}` });
    expect(api.storesCreateBudgetRequest).toHaveBeenCalledWith(
      expect.objectContaining({ body, headers: { "Idempotency-Key": ID } })
    );
  });

  it("leads to the list after a request went back, because it is a draft again", async () => {
    const reason = { note: "One is enough", round: "1", step: "manager" };
    expect(
      await giveBack("t3", "gaa", ID, reasonSchema.parse(reason))
    ).toMatchObject({ kind: "ok", to: "/gaa/budget" });
  });

  it("does nothing on the page of another organisation", async () => {
    api.storesGetAccess.mockReturnValue(
      answers({ ...access, organisation_id: "org_2" })
    );
    const decision = approveSchema.parse({ round: "1", step: "manager" });
    await expect(approve("t2", "gaa", ID, decision)).rejects.toThrow();
    await expect(loadBudget("t2", "gaa")).rejects.toThrow();
    expect(api.storesApproveBudgetRequest).not.toHaveBeenCalled();
    expect(api.storesListBudgetRequests).not.toHaveBeenCalled();
  });

  it("opens the list on what this person has to do", async () => {
    for (const [index, [extra, query]] of (
      [
        [{ budget_steps_held: ["manager"] }, { waiting_for_me: true }],
        [{ is_budget_deputy: true }, { waiting_for_me: true }],
        [{ can_receive_budget_requests: true }, { status: ["approved"] }],
        [{}, { mine: true }],
      ] as const
    ).entries()) {
      api.storesGetAccess.mockReturnValue(answers({ ...access, ...extra }));
      await loadBudget(`p${index}`, "gaa");
      expect(api.storesListBudgetRequests).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: { ...query, size: 50 } })
      );
    }
  });
});
