import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  storesApproveBudgetRequest: vi.fn(),
  storesCancelBudgetRequest: vi.fn(),
  storesCreateBudgetRequest: vi.fn(),
  storesGetAccess: vi.fn(),
  storesGetBudgetDeputy: vi.fn(),
  storesListBudgetRequests: vi.fn(),
  storesListPossibleBudgetDeputies: vi.fn(),
  storesReceiveBudgetRequest: vi.fn(),
  storesRejectBudgetRequest: vi.fn(),
  storesReturnBudgetRequest: vi.fn(),
  storesSetBudgetDeputy: vi.fn(),
  storesSubmitBudgetRequest: vi.fn(),
  storesUpdateBudgetRequest: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/budget/switch", () => ({ budgetOn: async () => true }));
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

import {
  approve,
  ask,
  cancel,
  change,
  giveBack,
  loadBudget,
  loadDeputy,
  loadForm,
  nameDeputy,
  receive,
  refuse,
  sendIt,
} from "@/lib/budget/data";
import {
  approveSchema,
  askSchema,
  changeSchema,
  deputySchema,
  reasonSchema,
} from "@/lib/budget/inputs";
import { BUDGET_PAGE, budgetFormPage } from "@/lib/budget/pages";
import { money, stateOf, typedAmount } from "@/lib/budget/words";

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
  for (const step of [
    api.storesCancelBudgetRequest,
    api.storesReceiveBudgetRequest,
    api.storesRejectBudgetRequest,
    api.storesSetBudgetDeputy,
    api.storesSubmitBudgetRequest,
    api.storesUpdateBudgetRequest,
  ]) {
    step.mockReturnValue(answers({ id: ID }));
  }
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

  it("accepts the API maximum and refuses one cent more", () => {
    const maximum = typedAmount(100_000_000_000);
    for (const requested of [maximum, "1,000,000,000.00"]) {
      expect(
        askSchema.parse({ ...form, requested }).requested_amount_minor
      ).toBe(100_000_000_000);
    }
    for (const requested of ["1000000000.01", "1,000,000,000.01"]) {
      expect(said(askSchema.safeParse({ ...form, requested }))).toBe(
        "Amount you ask for: that is too large"
      );
    }
  });

  it("refuses an amount that can be read in two ways", () => {
    for (const requested of ["", "1.234", "-5", "1e5", "ten", "1.200,50"]) {
      expect(said(askSchema.safeParse({ ...form, requested }))).toBe(
        "Amount you ask for: write it like 1200.50"
      );
    }
    // The first group after the comma could be cents.
    expect(said(askSchema.safeParse({ ...form, requested: "12,50" }))).toBe(
      "Amount you ask for: write it like 1200.50"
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

it("never drops what was typed about another item", () => {
  expect(
    said(askSchema.safeParse({ ...form, replaces_item: "Fax" }))
  ).toContain("You wrote about another item");
});

it("says which amount it cannot read", () => {
  expect(said(askSchema.safeParse({ ...form, budgeted: "12,50" }))).toBe(
    "Amount in the budget: write it like 1200.50"
  );
  expect(said(askSchema.safeParse({ ...form, requested: "" }))).toBe(
    "Amount you ask for: write it like 1200.50"
  );
});

describe("the calls", () => {
  it("opens the form also when the earlier requests cannot be read", async () => {
    api.storesListBudgetRequests.mockReturnValue({
      unwrap: () => Promise.reject(new Error("503")),
    });
    expect(await loadForm("f1", "gaa")).toMatchObject({
      draft: null,
      lines: [],
    });
  });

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

  it.each<[string, object, Record<string, number>, string, string[]]>([
    [
      "a signer",
      { budget_steps_held: ["manager"] },
      { waiting: 2 },
      "waiting",
      ["waiting", "mine", "all"],
    ],
    [
      "somebody who was the deputy and still has a request",
      {},
      { waiting: 1 },
      "waiting",
      ["waiting", "mine", "all"],
    ],
    [
      "a deputy in the accounts office with nothing to sign",
      { can_receive_budget_requests: true, is_budget_deputy: true },
      { approved: 3 },
      "approved",
      ["waiting", "approved", "mine", "all"],
    ],
    [
      "a signer with nothing to do",
      { budget_steps_held: ["manager"] },
      {},
      "waiting",
      ["waiting", "mine", "all"],
    ],
    ["somebody who only asks", {}, {}, "mine", ["mine", "all"]],
  ])("opens the list for %s", async (name, extra, counts, show, offered) => {
    api.storesGetAccess.mockReturnValue(answers({ ...access, ...extra }));
    api.storesListBudgetRequests.mockImplementation(({ query }) => {
      const list = query.waiting_for_me
        ? counts.waiting
        : query.status && counts.approved;
      return answers({ count: list ?? 0, data: [] });
    });
    const read = (await loadBudget(name, "gaa")) as unknown as {
      list: { offered: object; show: string };
    };
    expect(read.list.show).toBe(show);
    expect(Object.keys(read.list.offered)).toEqual(offered);
  });

  it("reads the page that was asked for", async () => {
    await loadBudget("t9", "gaa", "all", 3);
    expect(api.storesListBudgetRequests).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: { page: 3, size: 50 } })
    );
  });

  it("shows a deputy administrator without the reading right only the way there", async () => {
    const only = { ...access, can_read_budget_requests: false };
    api.storesGetAccess.mockReturnValue(
      answers({ ...only, can_manage_budget_deputy: true })
    );
    expect(await loadBudget("t10", "gaa")).toMatchObject({ list: null });
    expect(api.storesListBudgetRequests).not.toHaveBeenCalled();
    api.storesGetAccess.mockReturnValue(answers(only));
    await expect(loadBudget("t11", "gaa")).rejects.toThrow();
    await expect(loadDeputy("t12", "gaa")).rejects.toThrow();
    expect(api.storesGetBudgetDeputy).not.toHaveBeenCalled();
  });

  it("names the deputy with who was shown", async () => {
    const body = deputySchema.parse({
      replaces: "",
      state_key: "",
      user_id: ID,
    });
    expect(await nameDeputy("t13", "gaa", "register", body)).toMatchObject({
      kind: "ok",
      to: "/gaa/budget/deputy",
    });
    expect(api.storesSetBudgetDeputy).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { replaces: null, state_key: null, user_id: ID },
      })
    );
  });

  it("sends every other step with what the page showed", async () => {
    const seen = { revision: 4, round: 2 };
    const path = { request_id: ID };
    const sent = (call: object) => expect.objectContaining(call);
    const changed = changeSchema.parse({ ...form, revision: "4", round: "2" });
    await change("s1", "gaa", ID, changed);
    expect(api.storesUpdateBudgetRequest).toHaveBeenCalledWith(
      sent({ body: { ...body, ...seen }, path })
    );
    await sendIt("s2", "gaa", ID, seen);
    expect(api.storesSubmitBudgetRequest).toHaveBeenCalledWith(
      sent({ body: seen, path })
    );
    await cancel("s3", "gaa", ID, seen);
    expect(api.storesCancelBudgetRequest).toHaveBeenCalledWith(
      sent({ body: seen, path })
    );
    const reason = { note: "No money", round: 2, step: "manager" } as const;
    await refuse("s4", "gaa", ID, reason);
    expect(api.storesRejectBudgetRequest).toHaveBeenCalledWith(
      sent({ body: reason, path })
    );
    await receive("s5", "gaa", ID, { note: "PO 7" });
    expect(api.storesReceiveBudgetRequest).toHaveBeenCalledWith(
      sent({ body: { note: "PO 7" }, path })
    );
  });
});

it("calls a draft that came back by what happened to it", () => {
  const draft = { decisions: [], round: 2, status: "draft" };
  type Request = Parameters<typeof stateOf>[0];
  expect(stateOf(draft as unknown as Request)).toBe("Sent back for changes");
  expect(stateOf({ ...draft, round: 1 } as unknown as Request)).toBe(
    "Draft, not sent"
  );
});
