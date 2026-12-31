import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveAbsenteeAction } from "@/app/[orgSlug]/forms/absentee/actions";
import { saveParkingAction } from "@/app/[orgSlug]/me/parking/actions";
import { AbsenteeReportForm } from "@/components/absentee-report-form";
import { OrganisationPage } from "@/components/organisation-page";
import { ParkingForm } from "@/components/parking-forms";
import type { SetupFormState } from "@/lib/setup-form-state";
import { TYPED_ON } from "@/lib/use-kept-form";

vi.mock("@/app/[orgSlug]/forms/absentee/actions", () => ({
  saveAbsenteeAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/forms/actions", () => ({
  deleteDraftAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/me/parking/actions", () => ({
  saveParkingAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/parking/actions", () => ({
  issueDecalAction: vi.fn(),
}));

const saved = (change: string): SetupFormState => ({
  draft: { id: "form-1", updated_at: change },
  message: "Saved as a draft.",
  status: "done",
});
const SHARED = {
  coApprovers: { choices: [], state: "ready" as const },
  departmentName: "Met Office",
  orgSlug: "gaa",
  signature: { state: "missing" as const },
};

function draft() {
  fireEvent.click(screen.getByText("Save as a draft"));
}

function type(label: RegExp | string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const NOTES = /^Notes/u;

describe("a draft that is saved while somebody types on", () => {
  let answer: (state: SetupFormState) => void = vi.fn();

  beforeEach(() => {
    vi.mocked(saveAbsenteeAction)
      .mockReset()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        })
      )
      .mockResolvedValue(saved("2027-01-01T10:05:00Z"));
    render(
      <OrganisationPage account="me">
        <AbsenteeReportForm {...SHARED} account="me" people={[]} />
      </OrganisationPage>
    );
    type("Day of the absence", "2027-01-01");
    type("Reason", "TIME_OFF");
    type(NOTES, "Dentist");
    draft();
  });

  it("keeps the new words, and saves them into the same draft", async () => {
    await waitFor(() => expect(saveAbsenteeAction).toHaveBeenCalledOnce());
    type(NOTES, "Dentist, back at noon");
    answer(saved("2027-01-01T10:00:00Z"));
    await screen.findByText(`Saved as a draft. ${TYPED_ON}`);
    expect(screen.getByLabelText(NOTES)).toHaveValue("Dentist, back at noon");

    draft();
    await screen.findByText("Saved as a draft.");
    const [first, second] = vi
      .mocked(saveAbsenteeAction)
      .mock.calls.map(([, data]) => Object.fromEntries(data));
    expect(first).toMatchObject({ form_id: "", stays: "yes" });
    expect(second).toMatchObject({
      form_id: "form-1",
      notes: "Dentist, back at noon",
      shown_at: "2027-01-01T10:00:00Z",
    });
    expect(screen.getByLabelText(NOTES)).toHaveValue("Dentist, back at noon");
  });

  it("stays on the draft after a later save was refused", async () => {
    answer(saved("2027-01-01T10:00:00Z"));
    await screen.findByText("Saved as a draft.");
    vi.mocked(saveAbsenteeAction).mockResolvedValueOnce({
      message: "Try again.",
      status: "error",
    });
    draft();
    await screen.findByText("Try again.");
    draft();
    await screen.findByText("Saved as a draft.");
    const last = vi.mocked(saveAbsenteeAction).mock.calls.at(-1)?.[1];
    expect(last?.get("form_id")).toBe("form-1");
  });
});

it("keeps a parking application open on its draft", async () => {
  vi.mocked(saveParkingAction).mockResolvedValue(saved("2027-01-01T10:00:00Z"));
  render(
    <OrganisationPage account="me">
      <ParkingForm
        {...SHARED}
        initial={{
          action: "NEW_PERMIT",
          company: "",
          insuranceExpiry: "",
          insuranceIssue: "",
          other: "",
          phone: "",
          registration: "PA 1",
        }}
      />
    </OrganisationPage>
  );
  type("Vehicle registration number", "PA 2");
  draft();
  await screen.findByText("Saved as a draft.");
  expect(screen.getByLabelText("Vehicle registration number")).toHaveValue(
    "PA 2"
  );
  draft();
  await waitFor(() => expect(saveParkingAction).toHaveBeenCalledTimes(2));
  const second = vi.mocked(saveParkingAction).mock.calls[1]?.[1];
  expect(second?.get("permit_id")).toBe("form-1");
});
