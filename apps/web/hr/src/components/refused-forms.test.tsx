import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fileAbsenteeReportAction } from "@/app/[orgSlug]/forms/absentee/actions";
import { fileShiftExchangeAction } from "@/app/[orgSlug]/forms/shift-exchange/actions";
import { fileDailyStatusAction } from "@/app/[orgSlug]/forms/status/actions";
import { requestLeaveAction } from "@/app/[orgSlug]/me/leave/actions";
import { NO_ANSWER } from "@/lib/keep-on-loss";
import { sentFields } from "@/lib/sent-fields";
import { AbsenteeReportForm } from "./absentee-report-form";
import { DailyStatusForm } from "./daily-status-form";
import { LeaveRequestForm } from "./leave-request-form";
import { ShiftExchangeForm } from "./shift-exchange-form";

vi.mock("@/app/[orgSlug]/forms/absentee/actions", () => ({
  fileAbsenteeReportAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/me/leave/actions", () => ({
  requestLeaveAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/forms/status/actions", () => ({
  fileDailyStatusAction: vi.fn(),
}));
vi.mock("@/app/[orgSlug]/forms/shift-exchange/actions", () => ({
  fileShiftExchangeAction: vi.fn(),
}));

const COLLEAGUE = "33333333-3333-4333-8333-333333333333";
const SHARED = {
  departmentName: "Forecasting",
  orgSlug: "gaa",
  requestId: "first-opening",
  shifts: { byDay: {}, end: "2027-02-22", start: "2026-11-24" },
  signature: {
    imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    state: "saved" as const,
    version: "55555555-5555-4555-8555-555555555555",
  },
};

function refuse(_org: string, _previous: unknown, data: FormData) {
  return Promise.resolve({
    coApprovers: data.getAll("co_approver_user_ids").map(String),
    message: "Refused.",
    sent: sentFields(
      data,
      [...data.keys()].filter((name) => !name.startsWith("sign"))
    ),
    status: "error" as const,
  });
}

function fill(values: Record<string, string>) {
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
}

/** Send twice: the second time the fields start from what was kept. */
async function sendTwice(button: string) {
  for (let turn = 0; turn < 2; turn += 1) {
    const form = screen.getByRole("button", { name: button }).closest("form");
    await act(async () => form && fireEvent.submit(form));
  }
  expect(screen.getByRole("alert")).toHaveTextContent("Refused.");
}

function expectKept(values: Record<string, string>) {
  for (const [label, value] of Object.entries(values)) {
    expect(screen.getByLabelText(label)).toHaveValue(value);
  }
}

beforeEach(() => {
  vi.mocked(fileAbsenteeReportAction).mockImplementation(refuse);
  vi.mocked(fileShiftExchangeAction).mockImplementation(refuse);
  vi.mocked(requestLeaveAction).mockImplementation(refuse);
  vi.mocked(fileDailyStatusAction).mockImplementation(refuse);
});

describe("a refused form", () => {
  it("keeps the absentee report but asks to sign again", async () => {
    render(<AbsenteeReportForm {...SHARED} today="2026-12-24" />);
    const values = {
      "Absent from (optional)": "08:00",
      "Day of the absence": "2026-12-20",
      "How (optional)": "Phone",
      Notes: "Called at six",
      Reason: "OTHER",
      "Shift you were due to work (optional)": "D",
      "Until (optional)": "12:00",
    };
    fill(values);
    fireEvent.click(screen.getByLabelText("I contacted my supervisor"));
    const sign = screen.getAllByRole("checkbox").at(-1) as HTMLInputElement;
    fireEvent.click(sign);
    await sendTwice("Sign and send absentee report");
    expectKept(values);
    expect(screen.getByLabelText("I contacted my supervisor")).toBeChecked();
    expect(sign).not.toBeChecked();
  });

  it("keeps the leave request, with its co-approvers", async () => {
    render(
      <LeaveRequestForm
        {...SHARED}
        coApprovers={{
          choices: [{ name: "Ana Colleague", userId: COLLEAGUE }],
          state: "ready",
        }}
        noteRequiredTypes={["JURY_DUTY"]}
      />
    );
    const values = {
      "First day": "2026-12-21",
      "Last day": "2026-12-24",
      "Leave type": "JURY_DUTY",
    };
    fill(values);
    fill({ Reason: "Summons 12" });
    fireEvent.click(screen.getByLabelText("Ana Colleague"));
    await sendTwice("Sign and send leave request");
    expectKept({ ...values, Reason: "Summons 12" });
    expect(screen.getByLabelText("Ana Colleague")).toBeChecked();
  });

  it("keeps the daily status report, with each person's status", async () => {
    render(
      <DailyStatusForm
        {...SHARED}
        date="2026-12-24"
        entries={[
          {
            employee_name: "Ada Roberts",
            personnel_status: "UNCONFIRMED",
            user_id: COLLEAGUE,
          } as never,
        ]}
        shift="M"
      />
    );
    const values = { "Ada Roberts": "LATE", "If not, who and why": "Traffic" };
    fill(values);
    const [late] = screen.getAllByRole("radio", { name: "No" });
    fireEvent.click(late as HTMLElement);
    await sendTwice("Sign and send daily status report");
    expectKept(values);
    expect(late).toBeChecked();
  });

  it("keeps the shift exchange", async () => {
    render(
      <ShiftExchangeForm
        {...SHARED}
        colleagues={[{ name: "Ana Colleague", userId: COLLEAGUE }]}
      />
    );
    const values = {
      "Reason (optional)": "Family event",
      "Swap with": COLLEAGUE,
    };
    fill(values);
    const pairs = [
      ["Day", ["2026-12-20", "2026-12-22"]],
      ["Shift code", ["D", "N"]],
    ] as const;
    for (const [label, wanted] of pairs) {
      for (const [index, input] of screen.getAllByLabelText(label).entries()) {
        fireEvent.change(input, { target: { value: wanted[index] } });
      }
    }
    await sendTwice("Sign and send shift exchange");
    expectKept(values);
    for (const [label, wanted] of pairs) {
      for (const [index, input] of screen.getAllByLabelText(label).entries()) {
        expect(input).toHaveValue(wanted[index]);
      }
    }
  });

  it("keeps the form and its id when the answer is lost", async () => {
    const ids: unknown[] = [];
    vi.mocked(fileAbsenteeReportAction).mockImplementation((...sent) => {
      ids.push(sent[2].get("request_id"));
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    render(<AbsenteeReportForm {...SHARED} today="2026-12-24" />);
    fill({ "Day of the absence": "2026-12-20", Notes: "Called at six" });
    const button = screen.getByRole("button", {
      name: "Sign and send absentee report",
    });
    const form = button.closest("form") as HTMLFormElement;
    await act(async () => fireEvent.submit(form));
    expect(screen.getByRole("alert")).toHaveTextContent(NO_ANSWER);
    expectKept({ "Day of the absence": "2026-12-20", Notes: "Called at six" });
    await act(async () => fireEvent.submit(form));
    expect(ids).toEqual(["first-opening", "first-opening"]);
  });

  it("asks once about the day of a form left open overnight", async () => {
    render(<AbsenteeReportForm {...SHARED} today="2020-01-01" />);
    const form = screen
      .getByRole("button", { name: "Sign and send absentee report" })
      .closest("form") as HTMLFormElement;
    vi.mocked(fileAbsenteeReportAction).mockClear();
    await act(async () => fireEvent.submit(form));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This form was opened before today"
    );
    expect(fileAbsenteeReportAction).not.toHaveBeenCalled();
    await act(async () => fireEvent.submit(form));
    expect(fileAbsenteeReportAction).toHaveBeenCalledOnce();
  });
});
