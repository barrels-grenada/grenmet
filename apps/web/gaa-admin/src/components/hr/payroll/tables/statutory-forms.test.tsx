import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  DeductionTypeForm,
  EmployeeDeductionForm,
  SocialInsuranceForm,
  TaxTableForm,
} from "./statutory-forms";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const BASE = "http://localhost";
const API = `${BASE}/api/v1/hr/payroll`;
const COMMON = {
  organisationId: "org-a",
  securityUrl: "https://auth.example/security",
};

let sent: Record<string, unknown>[] = [];
const server = setupServer();
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  server.resetHandlers(
    http.post(`${API}/*`, async ({ request }) => {
      sent.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({}, { status: 201 });
    })
  );
  sent = [];
  refresh.mockClear();
});
afterAll(() => server.close());

function show(form: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient()}>{form}</QueryClientProvider>
  );
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function press(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

const alertText = () => screen.getByRole("alert").textContent;
const saved = () => waitFor(() => expect(refresh).toHaveBeenCalled());

describe("TaxTableForm", () => {
  const fill = () => {
    type("Code", "PAYE");
    type("Name", "Income tax");
    type("Annual allowance (XCD)", "36,000");
    type("Starts on", "2026-01-01");
    type("Band 1 rate in percent", "10");
  };
  const submit = () => press("Save income tax table");
  const fillTwoBands = (width: string) => {
    fill();
    press("Add band");
    type("Band 1 width in XCD", width);
    type("Band 2 rate in percent", "28");
  };
  function expectWidthRefused(width: string) {
    show(<TaxTableForm {...COMMON} />);
    fillTwoBands(width);
    submit();
    const field = screen.getByLabelText("Band 1 width in XCD");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(
      "Enter a width in XCD greater than zero."
    );
    expect(sent).toEqual([]);
  }

  it("needs a code and a name", () => {
    show(<TaxTableForm {...COMMON} />);
    submit();
    expect(alertText()).toBe("Give the table a code and a name.");
  });

  it("needs a valid allowance and a start date", () => {
    show(<TaxTableForm {...COMMON} />);
    fill();
    type("Annual allowance (XCD)", "lots");
    submit();
    expect(alertText()).toContain("Enter the annual allowance in XCD");
    expect(sent).toEqual([]);
  });

  it("refuses a band rate above 100 percent", () => {
    show(<TaxTableForm {...COMMON} />);
    fill();
    type("Band 1 rate in percent", "101");
    submit();
    expect(alertText()).toBe(
      "Each band needs a rate between 0 and 100 percent."
    );
    expect(sent).toEqual([]);
  });

  it("sends the bands in cents with no upper limit on the last", async () => {
    show(<TaxTableForm {...COMMON} />);
    fillTwoBands("24,000");
    submit();
    await saved();
    expect(sent[0]).toMatchObject({
      organisation_id: "org-a",
      annual_allowance_minor: 3_600_000,
      bands: [
        { width_minor: 2_400_000, rate: "0.1000" },
        { width_minor: null, rate: "0.2800" },
      ],
    });
  });

  it("drops a removed band from what is sent", async () => {
    show(<TaxTableForm {...COMMON} />);
    fill();
    press("Add band");
    fireEvent.click(
      screen.getAllByRole("button", { name: "Remove band" })[1] as HTMLElement
    );
    submit();
    await saved();
    expect(sent[0]?.bands).toEqual([{ width_minor: null, rate: "0.1000" }]);
  });
  it.each(["24,00O", "", "0"])(
    "refuses the width %j on a band before the last",
    (width) => expectWidthRefused(width)
  );

  it("shows why the API refused the table", async () => {
    const reason = "Tax band 1 must have a width greater than zero";
    server.use(
      http.post(`${API}/*`, () =>
        HttpResponse.json({ detail: reason }, { status: 400 })
      )
    );
    show(<TaxTableForm {...COMMON} />);
    fillTwoBands("24,000");
    submit();
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("SocialInsuranceForm", () => {
  const fill = () => {
    type("Code", "NIS");
    type("Name", "Insurance");
    type("Starts on", "2026-01-01");
    type("Employee rate (%)", "6.25");
    type("Employer rate (%)", "7");
    type("Monthly ceiling (XCD)", "5,000");
    type("Weekly ceiling (XCD)", "1154");
  };
  const submit = () => press("Save social insurance scheme");

  it.each([
    ["Name", "", "Give a code, a name and the start date."],
    ["Employee rate (%)", "6.255", "Enter both rates as percentages."],
    [
      "Weekly ceiling (XCD)",
      "",
      "Enter the monthly and weekly ceilings in XCD.",
    ],
  ])("refuses a bad %s", (label, value, message) => {
    show(<SocialInsuranceForm {...COMMON} />);
    fill();
    type(label, value);
    submit();
    expect(alertText()).toBe(message);
    expect(sent).toEqual([]);
  });

  it("sends rates as fractions and ceilings in cents", async () => {
    show(<SocialInsuranceForm {...COMMON} />);
    fill();
    submit();
    await saved();
    expect(sent[0]).toMatchObject({
      employee_rate: "0.0625",
      employer_rate: "0.0700",
      monthly_ceiling_minor: 500_000,
      weekly_ceiling_minor: 115_400,
    });
  });
});

describe("DeductionTypeForm", () => {
  const fill = (kind: string) => {
    type("Code", "UNION");
    type("Name", "Dues");
    type("Starts on", "2026-01-01");
    type("How it is calculated", kind);
  };
  const submit = () => press("Save deduction type");

  it("needs a code, a name and a date", () => {
    show(<DeductionTypeForm {...COMMON} />);
    submit();
    expect(alertText()).toBe("Give a code, a name and the start date.");
  });

  it.each(["PERCENT_OF_GROSS", "FIXED", "SPLIT_PREMIUM"])(
    "refuses a %s deduction without its figures",
    (kind) => {
      show(<DeductionTypeForm {...COMMON} />);
      fill(kind);
      submit();
      expect(alertText()).toContain("Check the amounts and percentages");
      expect(sent).toEqual([]);
    }
  );

  it.each([
    [
      "FIXED",
      { "Employee amount (XCD)": "25" },
      { employee_amount_minor: 2500 },
    ],
    [
      "SPLIT_PREMIUM",
      { "Premium (XCD)": "80", "Employee share (%)": "50" },
      { premium_minor: 8000, employee_share: "0.5000" },
    ],
    [
      "PERCENT_OF_BASIC",
      { "Employee rate (%)": "1", "Employer rate (%)": "2" },
      { employee_rate: "0.0100", employer_rate: "0.0200" },
    ],
  ])("sends the fields of a %s deduction", async (kind, inputs, body) => {
    show(<DeductionTypeForm {...COMMON} />);
    fill(kind);
    for (const [label, value] of Object.entries(inputs)) {
      type(label, value);
    }
    submit();
    await saved();
    expect(sent[0]).toMatchObject({ kind, ...body });
  });
});

describe("EmployeeDeductionForm", () => {
  const form = (
    <EmployeeDeductionForm
      {...COMMON}
      deductionTypes={[
        { id: "t1", name: "Staff loan", requires_authorisation: true },
      ]}
      employees={[{ user_id: "u1", name: "Sample Person" }]}
    />
  );
  const choose = () => {
    type("Employee", "u1");
    type("Deduction", "t1");
    type("Starts on", "2026-01-01");
  };
  const submit = () => press("Enrol employee");
  const fillEnrolment = (amount: string) => {
    choose();
    type("Employee amount (XCD, if fixed)", amount);
    type("Authorisation reference (required)", " AUTH-1 ");
  };

  it("needs an employee, a deduction and a date", () => {
    show(form);
    submit();
    expect(alertText()).toBe(
      "Choose the employee, the deduction and the start date."
    );
  });

  it("will not enrol without the signed authorisation the deduction needs", () => {
    show(form);
    choose();
    type("Authorisation reference (required)", "   ");
    submit();
    expect(alertText()).toContain("signed authorisation");
    expect(sent).toEqual([]);
  });

  it("enrols the chosen person with the amount in cents", async () => {
    show(form);
    fillEnrolment("150.50");
    submit();
    await saved();
    expect(sent[0]).toEqual({
      organisation_id: "org-a",
      user_id: "u1",
      deduction_type_id: "t1",
      employee_amount_minor: 15_050,
      effective_from: "2026-01-01",
      effective_to: null,
      authorisation_reference: "AUTH-1",
    });
  });

  it("refuses an employee amount that is not an amount", () => {
    show(form);
    fillEnrolment("15O.50");
    submit();
    const field = screen.getByLabelText("Employee amount (XCD, if fixed)");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(
      "Enter an amount in XCD, for example 150.50, or leave it blank."
    );
    expect(sent).toEqual([]);
  });

  it("sends no amount when the field is left blank", async () => {
    show(form);
    fillEnrolment("  ");
    submit();
    await saved();
    expect(sent[0]).toMatchObject({ employee_amount_minor: null });
  });

  it("shows the API's reason when it refuses the enrolment", async () => {
    server.use(
      http.post(`${API}/*`, () =>
        HttpResponse.json(
          { detail: "You cannot set up your own deductions" },
          { status: 409 }
        )
      )
    );
    show(form);
    choose();
    type("Authorisation reference (required)", "AUTH-1");
    submit();
    expect(
      await screen.findByText("You cannot set up your own deductions")
    ).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});
