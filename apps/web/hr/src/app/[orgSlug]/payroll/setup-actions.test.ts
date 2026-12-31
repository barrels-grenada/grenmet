// @vitest-environment node
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import {
  addDeductionTypeAction,
  addItemRateAction,
  addSchemeAction,
  addTaxTableAction,
  enrolEmployeeAction,
  recordBasicPayAction,
  saveDepartmentDefaultAction,
  saveExportSettingsAction,
  savePayProfileAction,
  setTableStateAction,
} from "./setup-actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "a" }),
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

const BASE = "http://localhost:8000/api/v1/hr/payroll";
const PERSON = "55555555-5555-4555-8555-555555555555";
const ITEM = "66666666-6666-4666-8666-666666666666";
const TABLE = "77777777-7777-4777-8777-777777777777";

const DEDUCTION = {
  code: "D",
  confirmation_note: null,
  confirmed_at: null,
  confirmed_by_name: null,
  confirmed_by_user_id: null,
  created_by_name: "Sam",
  created_by_user_id: PERSON,
  effective_from: "2027-01-01",
  effective_to: null,
  employee_amount_minor: null,
  employee_rate: null,
  employee_share: null,
  employer_amount_minor: null,
  employer_rate: null,
  is_active: true,
  name: "Deduction",
  organisation_id: "org-1",
  premium_minor: null,
  requires_authorisation: true,
  rule_state: "CONFIRMED",
  source_note: null,
};

const asked = vi.fn();
const codes = vi.fn();
const STEP_UP = "http://localhost:8000/api/v1/auth/sessions/me/step-up";
let status = 409;
let tables: () => Response;

const PROVENANCE = {
  confirmation_note: null,
  confirmed_at: null,
  confirmed_by_name: null,
  confirmed_by_user_id: null,
  created_by_name: "Sam",
  created_by_user_id: PERSON,
  rule_state: "PROVISIONAL",
};

const BASIC_ITEM = "88888888-8888-4888-8888-888888888888";
const PERCENTAGE = "99999999-9999-4999-8999-999999999999";

const server = setupServer(
  http.get(`${BASE}/items`, () =>
    HttpResponse.json({
      data: [
        {
          accepts_manual_lines: false,
          code: "BASIC",
          effective_from: "2026-01-01",
          effective_to: null,
          id: BASIC_ITEM,
          is_active: true,
          kind: "OTHER",
          method: "BASIC_SALARY",
          name: "Basic salary",
          organisation_id: "org-1",
          params: {},
          rule_state: "PROVISIONAL",
          source_reference: null,
          unit: "HOURS",
        },
        {
          accepts_manual_lines: true,
          code: "NIGHT",
          effective_from: "2026-01-01",
          effective_to: null,
          id: ITEM,
          is_active: true,
          kind: "OTHER",
          method: "MANUAL",
          name: "Night duty",
          organisation_id: "org-1",
          params: {},
          rule_state: "PROVISIONAL",
          source_reference: null,
          unit: "HOURS",
        },
      ],
      overtime_bands_available: false,
    })
  ),
  http.get(`${BASE}/department-settings`, () =>
    HttpResponse.json({
      data: [
        {
          department_id: "met",
          department_name: "Met Office",
          shift_worker_default: false,
        },
      ],
    })
  ),
  http.get(`${BASE}/statutory-tables`, () => tables()),
  http.all(`${BASE}/*`, async ({ request }) => {
    asked(
      request.method,
      request.url.slice(BASE.length),
      JSON.parse(await request.text())
    );
    return HttpResponse.json(
      { code: "x", detail: "Not now", errors: [] },
      { status }
    );
  })
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  asked.mockClear();
  status = 409;
  tables = () =>
    HttpResponse.json({
      deduction_types: [
        { ...DEDUCTION, id: PERCENTAGE, kind: "PERCENT_OF_BASIC" },
        { ...DEDUCTION, id: ITEM, kind: "FIXED" },
      ],
      social_insurance: [],
      tax_tables: [
        {
          ...PROVENANCE,
          annual_allowance_minor: 0,
          bands: [],
          code: "PAYE",
          deduct_social_insurance: false,
          effective_from: "2027-01-01",
          effective_to: null,
          id: TABLE,
          method: "ANNUALISED",
          name: "Income tax",
          organisation_id: "org-1",
          source_note: null,
        },
      ],
    });
});
afterAll(() => server.close());

type Values = Record<string, string | string[]>;

function fields(values: Values) {
  const data = new FormData();
  data.set("org_slug", "gaa");
  data.set("page_account", "me");
  for (const [key, value] of Object.entries(values)) {
    for (const one of [value].flat()) {
      data.append(key, one);
    }
  }
  return data;
}

const DATES = { effective_from: "2027-01-01", effective_to: "" };
const TABLE_FIELDS = { ...DATES, code: "X", name: "Name" };
const BASIC = {
  ...DATES,
  amount: "2,500",
  hours: "173.33",
  pay_basis: "SALARIED",
  user_id: PERSON,
};
const RATE = {
  ...DATES,
  multiplier: "1.5",
  pay_item_id: ITEM,
  rate_kind: "HOURLY_MULTIPLIER",
};
const TAX = {
  ...TABLE_FIELDS,
  allowance: "36000",
  band_rate: ["10", "28"],
  band_width: ["24,000", ""],
};
const SCHEME = {
  ...TABLE_FIELDS,
  employee_rate: "6.25",
  employer_rate: "7",
  monthly_ceiling: "5000",
  weekly_ceiling: "1250",
};
const ENROL = {
  ...DATES,
  amount: "",
  authorisation_reference: "Letter 4",
  deduction_type_id: TABLE,
  user_id: PERSON,
};
const STATE = {
  kind: "tax",
  note: "Circular 3",
  rule_state: "CONFIRMED",
  state_now: "PROVISIONAL",
  table_id: TABLE,
};

const SAVES: [
  string,
  typeof recordBasicPayAction,
  Values,
  string,
  string,
  object,
][] = [
  [
    "basic pay",
    recordBasicPayAction,
    BASIC,
    "POST",
    "/basic-pay",
    {
      amount_minor: 250_000,
      effective_to: null,
      organisation_id: "org-1",
      standard_monthly_hours: "173.33",
    },
  ],
  [
    "a rate without anything of a fixed amount",
    addItemRateAction,
    { ...RATE, amount: "5" },
    "POST",
    "/rates",
    {
      effective_from: "2027-01-01",
      effective_to: null,
      multiplier: "1.5",
      pay_item_id: ITEM,
      rate_kind: "HOURLY_MULTIPLIER",
      source_reference: null,
    },
  ],
  [
    "a tax table, the last band without a width",
    addTaxTableAction,
    TAX,
    "POST",
    "/tax-tables",
    {
      annual_allowance_minor: 3_600_000,
      bands: [
        { rate: "0.1000", width_minor: 2_400_000 },
        { rate: "0.2800", width_minor: null },
      ],
    },
  ],
  [
    "a social insurance table",
    addSchemeAction,
    SCHEME,
    "POST",
    "/social-insurance-schemes",
    { employee_rate: "0.0625", weekly_ceiling_minor: 125_000 },
  ],
  [
    "a split premium",
    addDeductionTypeAction,
    {
      ...TABLE_FIELDS,
      employee_share: "50",
      kind: "SPLIT_PREMIUM",
      premium: "90",
    },
    "POST",
    "/deduction-types",
    { employee_share: "0.5000", kind: "SPLIT_PREMIUM", premium_minor: 9000 },
  ],
  [
    "somebody's deduction",
    enrolEmployeeAction,
    ENROL,
    "POST",
    "/employee-deductions",
    { authorisation_reference: "Letter 4", employee_amount_minor: null },
  ],
  [
    "the state of a table",
    setTableStateAction,
    STATE,
    "PUT",
    `/statutory-tables/tax/${TABLE}/state`,
    { note: "Circular 3", rule_state: "CONFIRMED" },
  ],
  [
    "a pay profile",
    savePayProfileAction,
    { shift_worker: "no", user_id: PERSON },
    "PUT",
    `/profiles/${PERSON}`,
    {
      calendar_id: null,
      calendar_override_reason: null,
      organisation_id: "org-1",
      payroll_reference: null,
      shift_worker: false,
    },
  ],
  [
    "a department",
    saveDepartmentDefaultAction,
    { department_id: "met", shift_worker_default: "on" },
    "PUT",
    "/department-settings/met",
    { shift_worker_default: true },
  ],
  [
    "the export settings",
    saveExportSettingsAction,
    { NET_PAY_PAYABLE: "2100", bank_columns: ["currency", "reference"] },
    "PUT",
    "/export-settings",
    {
      bank_columns: ["currency", "reference"],
      gl_accounts: expect.objectContaining({
        GROSS_PAY_EXPENSE: "",
        NET_PAY_PAYABLE: "2100",
      }),
    },
  ],
];

describe("a save of the payroll set-up", () => {
  it.each(SAVES)(
    "sends %s once and shows the API's answer",
    async (_name, action, values, method, path, body) => {
      const state = await action(SETUP_FORM_IDLE, fields(values));
      expect(state).toEqual({ message: "Not now", status: "error" });
      expect(asked.mock.calls).toEqual([
        [method, path, expect.objectContaining(body)],
      ]);
    }
  );

  it.each(SAVES)(
    "refuses %s in an organisation that is not the person's",
    async (_name, action, values) => {
      const data = fields(values);
      data.set("org_slug", "other");
      expect((await action(SETUP_FORM_IDLE, data)).message).toContain(
        "You cannot change payroll"
      );
      expect(asked).not.toHaveBeenCalled();
    }
  );

  it("says that it may be saved already when no answer comes", async () => {
    status = 503;
    const state = await recordBasicPayAction(SETUP_FORM_IDLE, fields(BASIC));
    expect(state.message).toContain("it may be saved already");
  });

  const WRONG: [string, typeof recordBasicPayAction, Values, string][] = [
    ["no amount", recordBasicPayAction, { ...BASIC, amount: "0" }, "amount"],
    ["no hours", recordBasicPayAction, { ...BASIC, hours: "800" }, "hours"],
    [
      "dates the wrong way round",
      recordBasicPayAction,
      { ...BASIC, effective_to: "2026-12-31" },
      "The last day is before",
    ],
    [
      "an item of somebody else",
      addItemRateAction,
      { ...RATE, pay_item_id: TABLE },
      "pay item of this organisation",
    ],
    [
      "a rate for the basic salary",
      addItemRateAction,
      { ...RATE, pay_item_id: BASIC_ITEM },
      "pay item of this organisation",
    ],
    [
      "an own amount for a percentage",
      enrolEmployeeAction,
      { ...ENROL, amount: "150", deduction_type_id: PERCENTAGE },
      "only for a fixed deduction",
    ],
    [
      "half a guarantee",
      addItemRateAction,
      {
        ...RATE,
        amount: "20",
        guaranteed_hours: "4",
        rate_kind: "FIXED_AMOUNT",
      },
      "or neither",
    ],
    [
      "a band without a width",
      addTaxTableAction,
      { ...TAX, band_width: ["", ""] },
      "Band 1 needs a width",
    ],
    [
      "a band without a rate",
      addTaxTableAction,
      { ...TAX, band_rate: ["10", "x"] },
      "Band 2 needs a rate",
    ],
    ["no code", addSchemeAction, { ...SCHEME, code: " " }, "a code and a name"],
    [
      "no authorisation",
      enrolEmployeeAction,
      { ...ENROL, authorisation_reference: "" },
      "signed authorisation",
    ],
    [
      "a table somebody confirmed meanwhile",
      setTableStateAction,
      { ...STATE, state_now: "CONFIRMED" },
      "this table has changed",
    ],
    [
      "a table that is not here",
      setTableStateAction,
      { ...STATE, table_id: ITEM },
      "this table has changed",
    ],
    [
      "a foreign department",
      saveDepartmentDefaultAction,
      { department_id: "other" },
      "department of this organisation",
    ],
    ["no columns", saveExportSettingsAction, {}, "at least one column"],
  ];

  it("takes an own amount for a fixed deduction", async () => {
    await enrolEmployeeAction(
      SETUP_FORM_IDLE,
      fields({ ...ENROL, amount: "150.50", deduction_type_id: ITEM })
    );
    expect(asked).toHaveBeenCalledWith(
      "POST",
      "/employee-deductions",
      expect.objectContaining({ employee_amount_minor: 15_050 })
    );
  });

  it.each(WRONG)("refuses %s", async (_name, action, values, words) => {
    const state = await action(SETUP_FORM_IDLE, fields(values));
    expect(state.status).toBe("error");
    expect(state.message).toContain(words);
    expect(asked).not.toHaveBeenCalled();
  });

  it("asks for a new code when the confirmation has run out", async () => {
    tables = () =>
      HttpResponse.json(
        { code: "step_up_required", detail: "Confirm", errors: [] },
        { status: 403 }
      );
    const state = await setTableStateAction(SETUP_FORM_IDLE, fields(STATE));
    expect(state.code).toBe(true);
    expect(state.message).toContain("Enter a new code below");
    expect(asked).not.toHaveBeenCalled();
  });

  describe("when a change needs a new code", () => {
    let result = 200;

    beforeEach(() => {
      server.use(
        http.post(STEP_UP, async ({ request }) => {
          codes(await request.json());
          return HttpResponse.json(
            {
              expires_at: "2026-12-16T10:10:00Z",
              step_up_verified_at: "2026-12-16T10:00:00Z",
            },
            { status: result }
          );
        }),
        http.post(`${BASE}/basic-pay`, () => {
          asked();
          return HttpResponse.json(
            { code: "step_up_required", detail: "Confirm", errors: [] },
            { status: 403 }
          );
        })
      );
      codes.mockClear();
      result = 200;
    });

    it("asks for it in the form", async () => {
      const state = await recordBasicPayAction(SETUP_FORM_IDLE, fields(BASIC));
      expect(state).toMatchObject({ code: true, status: "error" });
      expect(codes).not.toHaveBeenCalled();
    });

    it("checks a typed code before it saves", async () => {
      await recordBasicPayAction(
        SETUP_FORM_IDLE,
        fields({ ...BASIC, step_up_code: "123 456" })
      );
      expect(codes).toHaveBeenCalledWith(
        expect.objectContaining({ code: "123456" })
      );
      expect(asked).toHaveBeenCalledOnce();
    });

    it.each([
      ["12", 200],
      ["123456", 403],
    ])("does not save with the code %s (%i)", async (code, answer) => {
      result = answer;
      const state = await recordBasicPayAction(
        SETUP_FORM_IDLE,
        fields({ ...BASIC, step_up_code: code })
      );
      expect(state).toMatchObject({ code: true, status: "error" });
      expect(asked).not.toHaveBeenCalled();
    });
  });
});
