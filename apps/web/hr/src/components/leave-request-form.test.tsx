import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestLeaveAction } from "@/app/[orgSlug]/me/leave/actions";
import { LeaveRequestForm } from "@/components/leave-request-form";

vi.mock("@/app/[orgSlug]/me/leave/actions", () => ({
  requestLeaveAction: vi.fn(),
}));

function fill(values: { type?: string; start?: string; end?: string }) {
  if (values.type) {
    fireEvent.change(screen.getByLabelText("Leave type"), {
      target: { value: values.type },
    });
  }
  if (values.start) {
    fireEvent.change(screen.getByLabelText("First day"), {
      target: { value: values.start },
    });
  }
  if (values.end) {
    fireEvent.change(screen.getByLabelText("Last day"), {
      target: { value: values.end },
    });
  }
}

function submit() {
  const form = screen
    .getByRole("button", { name: "Send leave request" })
    .closest("form");
  if (!form) {
    throw new Error("The leave request form is missing");
  }
  fireEvent.submit(form);
}

beforeEach(() => {
  vi.mocked(requestLeaveAction).mockReset();
});

describe("LeaveRequestForm", () => {
  it("shows the person's department as text, not as a field", () => {
    render(<LeaveRequestForm departmentName="Forecasting" orgSlug="gaa" />);
    expect(screen.getByText("Forecasting")).toBeInTheDocument();
    expect(
      document.querySelector('[name="department_id"]')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Professional appointment" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Vacation" })
    ).toBeInTheDocument();
  });

  it("stops an end date before the start date without calling the server", async () => {
    render(<LeaveRequestForm departmentName="Forecasting" orgSlug="gaa" />);
    fill({ type: "VACATION", start: "2026-12-24", end: "2026-12-21" });
    submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The last day must be on or after the first day."
    );
    expect(requestLeaveAction).not.toHaveBeenCalled();
  });

  it("makes the note the required reason for jury duty", () => {
    render(<LeaveRequestForm departmentName="Forecasting" orgSlug="gaa" />);
    expect(screen.getByLabelText("Note (optional)")).not.toBeRequired();
    fill({ type: "JURY_DUTY" });
    expect(screen.getByLabelText("Reason")).toBeRequired();
    expect(
      screen.getByText("Enter the jury summons reference.")
    ).toBeInTheDocument();
  });

  it("shows the API's error and keeps the form", async () => {
    vi.mocked(requestLeaveAction).mockResolvedValue({
      status: "error",
      message: "Not enough vacation balance",
    });
    render(<LeaveRequestForm departmentName="Forecasting" orgSlug="gaa" />);
    fill({ type: "VACATION", start: "2026-12-21", end: "2026-12-24" });
    submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not enough vacation balance"
    );
    expect(requestLeaveAction).toHaveBeenCalledTimes(1);
    const [orgSlug, , data] = vi.mocked(requestLeaveAction).mock.calls[0] ?? [];
    expect(orgSlug).toBe("gaa");
    expect((data as FormData).get("start_date")).toBe("2026-12-21");
    expect(
      screen.getByRole("button", { name: "Send leave request" })
    ).toBeInTheDocument();
  });

  it("says Sending while the request is in flight, then that it waits for approval", async () => {
    let finish: (value: { status: "done"; message: string }) => void = () => {
      // replaced below
    };
    vi.mocked(requestLeaveAction).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    render(<LeaveRequestForm departmentName="Forecasting" orgSlug="gaa" />);
    fill({ type: "SICK", start: "2026-12-21", end: "2026-12-21" });
    submit();

    expect(
      await screen.findByRole("button", { name: "Sending…" })
    ).toBeDisabled();
    finish({
      status: "done",
      message: "Your leave request was sent and is waiting for approval.",
    });
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "waiting for approval"
      )
    );
    expect(
      screen.getByRole("link", { name: "View my leave requests" })
    ).toHaveAttribute("href", "/gaa/me/leave");
  });
});
