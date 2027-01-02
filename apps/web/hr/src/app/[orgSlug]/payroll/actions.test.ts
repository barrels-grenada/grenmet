// @vitest-environment node
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { PayPeriodLoad } from "@/lib/hr-payroll-period";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import {
  addPayLineAction,
  changePayPeriodAction,
  createPayCalendarAction,
  openPayPeriodAction,
  removePayLineAction,
  returnPayPeriodAction,
} from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "a" }),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`to ${to}`);
  }),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async (_token: string, slug: string) =>
    slug === "gaa"
      ? { organisation: { id: "org-1", slug: "gaa" }, state: "granted" }
      : { state: "not-granted" }
  ),
}));
vi.mock("@/lib/hr-payroll-period", () => ({ loadPayPeriod: vi.fn() }));

const BASE = "http://localhost:8000/api/v1/hr/payroll";
const PERIOD = "33333333-3333-4333-8333-333333333333";
const LINE = "44444444-4444-4444-8444-444444444444";
const PERSON = "55555555-5555-4555-8555-555555555555";
const ITEM = "66666666-6666-4666-8666-666666666666";
const REVIEW = "77777777-7777-4777-8777-777777777777";
const WARNINGS = "a".repeat(64);
const SENT = "2027-01-02T10:00:00Z";

const asked = vi.fn();
let reply: () => Response;
const server = setupServer(
  http.get(`${BASE}/calendars`, () =>
    HttpResponse.json({
      count: 1,
      data: [
        {
          anchor_date: null,
          approval_department_id: "fin",
          created_at: SENT,
          frequency: "MONTHLY",
          id: ITEM,
          is_default: true,
          name: "Monthly",
          organisation_id: "org-1",
          rule_state: "CONFIRMED",
        },
      ],
    })
  ),
  http.all(`${BASE}/*`, async ({ request }) => {
    const text = await request.text();
    asked(
      request.method,
      request.url.slice(BASE.length),
      text ? JSON.parse(text) : null
    );
    return reply();
  })
);

function refuse(status: number, detail: string) {
  reply = () =>
    HttpResponse.json({ code: "x", detail, errors: [] }, { status });
}

function sentAt(submitted: string | null, load?: PayPeriodLoad) {
  vi.mocked(loadPayPeriod).mockResolvedValue(
    load ??
      ({
        detail: { period: { status: "OPEN", submitted_at: submitted } },
        ok: true,
      } as never)
  );
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  asked.mockClear();
  refuse(409, "Not now");
  sentAt(null);
});
afterEach(() => vi.mocked(loadPayPeriod).mockReset());
afterAll(() => server.close());

function fields(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    org_slug: "gaa",
    page_account: "me",
    period_id: PERIOD,
    sent_at: "",
    workflow_instance_id: REVIEW,
    ...values,
  })) {
    data.set(key, value);
  }
  return data;
}

const LINE_FIELDS = {
  pay_item_id: ITEM,
  quantity: "1.5",
  reason: "Called out",
  user_id: PERSON,
  work_date: "",
};

describe("a change of a pay period", () => {
  it.each([
    ["compute", "/computation", {}],
    ["submit", "/submission", {}],
    ["approve", "/approval", { sure: "on" }],
    ["close", "/closure", { sure: "on" }],
    ["issue", "/issue-approval", { sure: "on" }],
    ["refresh", "/table-state-refresh", {}],
  ])(
    "%s asks the API once and shows its answer",
    async (change, path, more) => {
      const state = await changePayPeriodAction(
        SETUP_FORM_IDLE,
        fields({ change, ...more })
      );
      expect(state).toEqual({ message: "Not now", status: "error" });
      expect(asked).toHaveBeenCalledTimes(1);
      expect(asked.mock.calls[0]?.slice(0, 2)).toEqual([
        "POST",
        `/periods/${PERIOD}${path}`,
      ]);
    }
  );

  it.each(["approve", "close", "issue"])(
    "does not %s without the tick",
    async (change) => {
      const state = await changePayPeriodAction(
        SETUP_FORM_IDLE,
        fields({ change })
      );
      expect(state.message).toContain("Tick that you");
      expect(asked).not.toHaveBeenCalled();
    }
  );

  it("does not approve hours that were sent again since", async () => {
    sentAt("2027-01-03T10:00:00Z");
    const state = await changePayPeriodAction(
      SETUP_FORM_IDLE,
      fields({ change: "approve", sent_at: SENT, sure: "on" })
    );
    expect(state.message).toContain("has changed since you opened the page");
    expect(asked).not.toHaveBeenCalled();
  });

  it("sends the version on the approval form", async () => {
    await changePayPeriodAction(
      SETUP_FORM_IDLE,
      fields({ change: "approve", sure: "on" })
    );
    expect(asked).toHaveBeenCalledWith("POST", `/periods/${PERIOD}/approval`, {
      workflow_instance_id: REVIEW,
    });
  });

  it("sends the warning version only after the preparer ticks the form", async () => {
    const submit = (values: Record<string, string>) =>
      changePayPeriodAction(
        SETUP_FORM_IDLE,
        fields({ change: "submit", warning_version: WARNINGS, ...values })
      );
    await submit({});
    expect(asked).toHaveBeenLastCalledWith(
      "POST",
      `/periods/${PERIOD}/submission`,
      {
        warning_version: null,
      }
    );
    await submit({ warnings_checked: "on" });
    expect(asked).toHaveBeenLastCalledWith(
      "POST",
      `/periods/${PERIOD}/submission`,
      {
        warning_version: WARNINGS,
      }
    );
  });

  it("refuses an unknown change, person, organisation and period", async () => {
    const send = (values: Record<string, string>) =>
      changePayPeriodAction(
        SETUP_FORM_IDLE,
        fields({ change: "compute", ...values })
      );
    expect((await send({ change: "toString" })).status).toBe("error");
    expect((await send({ page_account: "other" })).status).toBe("error");
    expect((await send({ org_slug: "elsewhere" })).status).toBe("error");
    expect((await send({ period_id: "../x" })).status).toBe("error");
    sentAt(null, { ok: false, reason: "not-granted" });
    expect((await send({})).message).toContain("is not here");
    expect(asked).not.toHaveBeenCalled();
  });

  it("says that a change without an answer may be done", async () => {
    refuse(500, "secret detail");
    const state = await changePayPeriodAction(
      SETUP_FORM_IDLE,
      fields({ change: "compute" })
    );
    expect(state.message).toContain("may be done already");
  });

  it.each(["issue", "refresh"])(
    "asks for a new code in the form before %s",
    async (change) => {
      reply = () =>
        HttpResponse.json(
          { code: "step_up_required", detail: "Confirm", errors: [] },
          { status: 403 }
        );
      const send = (values: Record<string, string> = {}) =>
        changePayPeriodAction(
          SETUP_FORM_IDLE,
          fields({ change, sure: "on", ...values })
        );
      const state = await send();
      expect(state).toMatchObject({ code: true, status: "error" });
      expect(state.message).toContain("Enter a new code below");
      asked.mockClear();
      expect(await send({ step_up_code: "12" })).toMatchObject({ code: true });
      expect(asked).not.toHaveBeenCalled();
    }
  );

  it("says how to get the second sign-in step", async () => {
    refuse(403, "Set up two-step verification (code_x)");
    const state = await changePayPeriodAction(
      SETUP_FORM_IDLE,
      fields({ change: "approve", sure: "on" })
    );
    expect(state.message).toContain("has not passed two-step verification");
    expect(state.message).not.toContain("code_x");
  });
});

it("returns a period only with a reason", async () => {
  expect(
    (await returnPayPeriodAction(SETUP_FORM_IDLE, fields({ comments: " a " })))
      .status
  ).toBe("error");
  expect(asked).not.toHaveBeenCalled();
  await returnPayPeriodAction(
    SETUP_FORM_IDLE,
    fields({ comments: "Two days miss" })
  );
  expect(asked).toHaveBeenCalledWith("POST", `/periods/${PERIOD}/return`, {
    comments: "Two days miss",
    workflow_instance_id: REVIEW,
  });
});

describe("a line by hand", () => {
  it.each([
    { quantity: "0" },
    { quantity: "-1" },
    { quantity: "1.234" },
    { quantity: "" },
    { reason: "x" },
    { user_id: "" },
    { work_date: "soon" },
  ])("is checked first: %j", async (wrong) => {
    const state = await addPayLineAction(
      SETUP_FORM_IDLE,
      fields({ ...LINE_FIELDS, ...wrong })
    );
    expect(state.status).toBe("error");
    expect(asked).not.toHaveBeenCalled();
  });

  it("is sent as typed", async () => {
    await addPayLineAction(SETUP_FORM_IDLE, fields(LINE_FIELDS));
    expect(asked).toHaveBeenCalledWith("POST", `/periods/${PERIOD}/lines`, {
      pay_item_id: ITEM,
      quantity: "1.5",
      reason: "Called out",
      user_id: PERSON,
      work_date: null,
    });
  });

  it("goes away and the same page of lines comes back", async () => {
    reply = () => new HttpResponse(null, { status: 204 });
    await expect(
      removePayLineAction(SETUP_FORM_IDLE, fields({ line_id: LINE, page: "2" }))
    ).rejects.toThrow(`to /gaa/payroll/${PERIOD}?done=removed&page=2`);
    expect(asked).toHaveBeenCalledWith(
      "DELETE",
      `/periods/${PERIOD}/lines/${LINE}`,
      null
    );
  });
});

describe("a new period or calendar", () => {
  it("opens a period only in a calendar of this organisation", async () => {
    const send = (calendar: string) =>
      openPayPeriodAction(
        SETUP_FORM_IDLE,
        fields({ calendar_id: calendar, start_date: "2027-01-01" })
      );
    expect((await send(LINE)).message).toContain("Choose a pay calendar");
    expect(asked).not.toHaveBeenCalled();
    await send(ITEM);
    expect(asked).toHaveBeenCalledWith("POST", "/periods", {
      calendar_id: ITEM,
      start_date: "2027-01-01",
    });
  });

  it("asks for the first day of a fortnight", async () => {
    const send = (anchor: string) =>
      createPayCalendarAction(
        SETUP_FORM_IDLE,
        fields({
          anchor_date: anchor,
          department_id: "fin",
          frequency: "FORTNIGHTLY",
          name: "Pay",
        })
      );
    expect((await send("")).message).toContain("first day");
    expect(asked).not.toHaveBeenCalled();
    await send("2027-01-08");
    expect(asked).toHaveBeenCalledWith("POST", "/calendars", {
      anchor_date: "2027-01-08",
      approval_department_id: "fin",
      frequency: "FORTNIGHTLY",
      name: "Pay",
      organisation_id: "org-1",
    });
  });
});
