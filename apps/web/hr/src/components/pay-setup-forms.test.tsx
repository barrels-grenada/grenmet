import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDeductionTypeAction,
  addTaxTableAction,
  recordBasicPayAction,
  setTableStateAction,
} from "@/app/[orgSlug]/payroll/setup-actions";
import { OrganisationPage } from "@/components/organisation-page";
import { BasicPayForm } from "@/components/pay-rate-forms";
import {
  DeductionTypeForm,
  EnrolForm,
  TableStateForm,
  TaxTableForm,
} from "@/components/pay-table-forms";
import {
  NO_ANSWER,
  TYPED_AFTER_DATED,
  TYPED_AFTER_NEW,
} from "@/lib/use-kept-form";

vi.mock("@/app/[orgSlug]/payroll/setup-actions", () => ({
  addDeductionTypeAction: vi.fn(),
  addItemRateAction: vi.fn(),
  addSchemeAction: vi.fn(),
  addTaxTableAction: vi.fn(),
  enrolEmployeeAction: vi.fn(),
  recordBasicPayAction: vi.fn(),
  setTableStateAction: vi.fn(),
}));

const SAVED = { message: "Saved.", status: "done" as const };

beforeEach(() => {
  vi.mocked(addDeductionTypeAction).mockReset().mockResolvedValue(SAVED);
  vi.mocked(addTaxTableAction).mockReset().mockResolvedValue(SAVED);
  vi.mocked(setTableStateAction).mockReset().mockResolvedValue(SAVED);
});

function show(form: React.ReactNode) {
  render(<OrganisationPage account="me">{form}</OrganisationPage>);
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("the payroll set-up forms", () => {
  it("sends a width for every band but the last", async () => {
    show(<TaxTableForm orgSlug="gaa" />);
    fireEvent.click(screen.getByText("Add a band"));
    type("Band 1 width (XCD)", "24000");
    type("Band 1 rate (%)", "10");
    type("Band 2 rate (%)", "28");
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    await waitFor(() => expect(addTaxTableAction).toHaveBeenCalled());
    const data = vi.mocked(addTaxTableAction).mock.calls[0]?.[1];
    expect(data?.getAll("band_width")).toEqual(["24000", ""]);
    expect(data?.getAll("band_rate")).toEqual(["10", "28"]);
  });

  it("shows the fields of the chosen kind, and starts again after a save", async () => {
    show(<DeductionTypeForm orgSlug="gaa" />);
    type("How it is worked out", "FIXED");
    expect(screen.getByLabelText("Employee pays (XCD)")).toBeRequired();
    expect(screen.queryByLabelText("Employee pays (%)")).toBeNull();
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    await screen.findByText("Saved.");
    // The form is emptied just after the message shows.
    await waitFor(() =>
      expect(screen.getByLabelText("How it is worked out")).toHaveValue(
        "PERCENT_OF_BASIC"
      )
    );
    expect(screen.getByLabelText("Employee pays (%)")).toBeInTheDocument();
  });

  it("asks for an own amount only for a fixed deduction", () => {
    show(
      <EnrolForm
        deductions={[
          { fixed: false, label: "Pension", value: "d1" },
          { fixed: true, label: "Union dues", value: "d2" },
        ]}
        orgSlug="gaa"
        people={[]}
      />
    );
    const own = "Own amount (XCD, empty for the usual one)";
    expect(screen.queryByLabelText(own)).toBeNull();
    type("Deduction", "d1");
    expect(screen.queryByLabelText(own)).toBeNull();
    type("Deduction", "d2");
    expect(screen.getByLabelText(own)).toBeInTheDocument();
  });

  it("offers only the states that a table does not have", () => {
    show(
      <TableStateForm
        kind="tax"
        name="Income tax"
        orgSlug="gaa"
        state="CONFIRMED"
        tableId="t1"
      />
    );
    expect(
      screen
        .getAllByRole("option", { hidden: true })
        .map((option) => option.textContent)
    ).toEqual(["Confirmed by the owner", "Provisional again"]);
  });

  it("asks for a new code in the form, and keeps what was typed", async () => {
    show(<DeductionTypeForm orgSlug="gaa" />);
    vi.mocked(addDeductionTypeAction).mockResolvedValueOnce({
      code: true,
      message: "Enter a new code below.",
      status: "error",
    });
    type("Name", "Union dues");
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    // Not required: whoever used a passkey in another tab leaves it empty.
    expect(
      await screen.findByLabelText("Authenticator code")
    ).not.toBeRequired();
    expect(screen.getByLabelText("Name")).toHaveValue("Union dues");
    type("Authenticator code", "123456");
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    await screen.findByText("Saved.");
    const data = vi.mocked(addDeductionTypeAction).mock.calls[1]?.[1];
    expect(data?.get("step_up_code")).toBe("123456");
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  });

  it("keeps the form and its words when no answer comes back", async () => {
    vi.mocked(addDeductionTypeAction).mockRejectedValueOnce(
      new TypeError("Failed to fetch")
    );
    show(<DeductionTypeForm orgSlug="gaa" />);
    type("Name", "Union dues");
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    await screen.findByText(NO_ANSWER);
    expect(screen.getByLabelText("Name")).toHaveValue("Union dues");
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    await screen.findByText("Saved.");
    expect(addDeductionTypeAction).toHaveBeenCalledTimes(2);
  });

  it("keeps what is typed while it saves, and says so", async () => {
    let answer: (state: typeof SAVED) => void = vi.fn();
    vi.mocked(addDeductionTypeAction).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    show(<DeductionTypeForm orgSlug="gaa" />);
    type("Name", "Union");
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    await screen.findByText("Saving…");
    type("Name", "Union dues");
    // Every answer is a new object, as from the server.
    answer({ ...SAVED });
    await screen.findByText(`Saved. ${TYPED_AFTER_NEW}`);
    expect(screen.getByLabelText("Name")).toHaveValue("Union dues");
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    await screen.findByText("Saved.");
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue(""));
  });

  it("asks for other dates where a second basic pay cannot have the same", async () => {
    let answer: (state: typeof SAVED) => void = vi.fn();
    vi.mocked(recordBasicPayAction).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    show(<BasicPayForm orgSlug="gaa" people={[]} />);
    type("Basic pay a month (XCD)", "2500");
    fireEvent.submit(screen.getByRole("form", { hidden: true }));
    await screen.findByText("Saving…");
    type("Basic pay a month (XCD)", "2600");
    answer({ ...SAVED });
    await screen.findByText(`Saved. ${TYPED_AFTER_DATED}`);
    expect(screen.getByLabelText("Basic pay a month (XCD)")).toHaveValue(
      "2600"
    );
  });
});
