import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveAbsenteeAction } from "@/app/[orgSlug]/forms/absentee/actions";
import { saveParkingAction } from "@/app/[orgSlug]/me/parking/actions";
import { AbsenteeReportForm } from "@/components/absentee-report-form";
import { OrganisationPage } from "@/components/organisation-page";
import { ParkingForm } from "@/components/parking-forms";
import type { SetupFormState } from "@/lib/setup-form-state";
import { NO_ANSWER, TYPED_ON } from "@/lib/use-kept-form";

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
  const button = screen.getByText("Save as a draft");
  // A draft needs no signature. jsdom checks the form all the same.
  expect(button).toHaveAttribute("formnovalidate");
  button.closest("form")?.setAttribute("novalidate", "");
  fireEvent.click(button);
}

function type(label: RegExp | string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const NOTES = /^Notes/u;
const SHIFT = /^Shift that was due/u;
const SIGN = /^I sign this/u;
const SIGNATURE = {
  imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
  state: "saved" as const,
  version: "55555555-5555-4555-8555-555555555555",
};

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

describe("an absentee report that is sent, or saved without an answer", () => {
  const signed = { ...SHARED, signature: SIGNATURE };

  function show() {
    render(
      <OrganisationPage account="me">
        <AbsenteeReportForm {...signed} account="me" people={[]} />
      </OrganisationPage>
    );
    type("Day of the absence", "2027-01-01");
    type("Reason", "TIME_OFF");
  }
  const lastData = () =>
    vi.mocked(saveAbsenteeAction).mock.calls.at(-1)?.[1] as FormData;

  beforeEach(() => {
    vi.mocked(saveAbsenteeAction).mockReset();
  });

  it("locks the fields while it is sent, and opens them after a refusal", async () => {
    let answer: (state: SetupFormState) => void = vi.fn();
    vi.mocked(saveAbsenteeAction).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    show();
    fireEvent.click(screen.getByLabelText(SIGN));
    fireEvent.click(screen.getByText("Sign and send absentee report"));
    await waitFor(() => expect(screen.getByLabelText(NOTES)).toBeDisabled());
    expect(lastData().get("reason")).toBe("TIME_OFF");
    answer({ message: "Not now.", status: "error" });
    await screen.findByText("Not now.");
    expect(screen.getByLabelText(NOTES)).toBeEnabled();
    expect(screen.getByLabelText("Reason")).toHaveValue("TIME_OFF");
  });

  it("does not lock them for a draft", async () => {
    let answer: (state: SetupFormState) => void = vi.fn();
    vi.mocked(saveAbsenteeAction).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    show();
    draft();
    await waitFor(() => expect(saveAbsenteeAction).toHaveBeenCalledOnce());
    expect(screen.getByLabelText(NOTES)).toBeEnabled();
    // React holds back every later action until this one has ended.
    answer(saved("2027-01-01T10:00:00Z"));
    await screen.findByText("Saved as a draft.");
  });

  it("tells the next save that the last one got no answer", async () => {
    vi.mocked(saveAbsenteeAction)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ message: "Check it.", status: "error" })
      .mockResolvedValue(saved("2027-01-01T10:00:00Z"));
    show();
    draft();
    await screen.findByText(NO_ANSWER);
    expect(lastData().has("unsure")).toBe(false);
    draft();
    await screen.findByText("Check it.");
    expect(lastData().get("unsure")).toBe("yes");
    draft();
    await screen.findByText("Saved as a draft.");
    expect(lastData().get("unsure")).toBe("yes");
    draft();
    await waitFor(() => expect(saveAbsenteeAction).toHaveBeenCalledTimes(4));
    expect(lastData().has("unsure")).toBe(false);
  });

  it("empties the shift of the old day after the first save, not a new one", async () => {
    vi.mocked(saveAbsenteeAction).mockImplementation(() =>
      Promise.resolve(saved("2027-01-01T10:00:00Z"))
    );
    show();
    type(SHIFT, "N");
    draft();
    await screen.findByText("Saved as a draft.");
    type("Day of the absence", "2027-01-02");
    expect(screen.getByLabelText(SHIFT)).toHaveValue("");
    type(SHIFT, "N");
    type("Day of the absence", "2027-01-03");
    expect(screen.getByLabelText(SHIFT)).toHaveValue("N");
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
