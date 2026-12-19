import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  LeaveToApprove,
  PayrollPeriod,
  RosterGaps,
} from "@/components/hr-dashboard-sections";

const TWO_MORE = /2 more leave requests are waiting/u;
const THREE_MORE = /3 more leave requests are waiting/u;
const GONE = { ok: false, reason: "not-granted" } as const;
const BROKEN = { ok: false, reason: "unavailable" } as const;

describe("LeaveToApprove", () => {
  it("lists who is waiting, the department and how long", () => {
    render(
      <LeaveToApprove
        load={{
          ok: true,
          value: {
            oldestDays: 3,
            elsewhere: 2,
            items: [
              {
                department: "Fire",
                instanceId: "i-1",
                waitingDays: 3,
                who: "Test Person",
              },
            ],
          },
        }}
        reviewHref="https://admin.example.test/hr/approvals"
      />
    );
    expect(screen.getByText("Test Person")).toBeInTheDocument();
    expect(screen.getByText("Waiting 3 days")).toBeInTheDocument();
    expect(screen.getByText("1 waiting · oldest 3 days")).toBeInTheDocument();
    expect(screen.getByText(TWO_MORE)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Review in GMS Admin" })
    ).toHaveAttribute("href", "https://admin.example.test/hr/approvals");
  });

  it("counts requests it cannot place, without naming anyone", () => {
    render(
      <LeaveToApprove
        load={{
          ok: true,
          value: { items: [], elsewhere: 3, oldestDays: null },
        }}
        reviewHref="https://admin.example.test/hr/approvals"
      />
    );
    expect(screen.getByText(THREE_MORE)).toBeInTheDocument();
    expect(screen.queryByText("Nothing waiting")).not.toBeInTheDocument();
  });

  it("says nothing is waiting rather than showing a blank card", () => {
    render(
      <LeaveToApprove
        load={{
          ok: true,
          value: { items: [], elsewhere: 0, oldestDays: null },
        }}
      />
    );
    expect(screen.getByText("Nothing waiting")).toBeInTheDocument();
  });

  it("is left out when not granted and an alert when the read failed", () => {
    const { container, rerender } = render(<LeaveToApprove load={GONE} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<LeaveToApprove load={BROKEN} />);
    expect(screen.getByRole("alert")).toHaveTextContent("could not load");
  });
});

describe("PayrollPeriod", () => {
  it("draws steps with the current one marked", () => {
    render(
      <PayrollPeriod
        load={{
          ok: true,
          value: {
            calendar: "Monthly",
            startDate: "2026-12-01",
            endDate: "2026-12-31",
            steps: [
              { name: "Inputs open", state: "done" },
              { name: "In review", state: "current" },
              { name: "Approved", state: "upcoming" },
            ],
          },
        }}
        payrollHref="/gaa/payroll"
      />
    );
    expect(screen.getByText("In review").closest("li")).toHaveAttribute(
      "aria-current",
      "step"
    );
    expect(screen.getByText("Now · period ends 31 Dec")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Payroll" })).toHaveAttribute(
      "href",
      "/gaa/payroll"
    );
  });

  it("says there is no period when the list is empty", () => {
    render(<PayrollPeriod load={{ ok: true, value: null }} payrollHref="/x" />);
    expect(screen.getByText("No pay period yet")).toBeInTheDocument();
  });
});

describe("RosterGaps", () => {
  it("shows cover per shift with a written status", () => {
    render(
      <RosterGaps
        load={{
          ok: true,
          value: {
            date: "2026-12-19",
            departmentsTotal: 20,
            failed: 1,
            rows: [
              {
                department: "Fire",
                shift: "Evening 14:00 to 22:00",
                rostered: 6,
                away: 1,
              },
              {
                department: "Ops",
                shift: "Day 06:00 to 14:00",
                rostered: 3,
                away: 0,
              },
            ],
          },
        }}
        rosterHref="/gaa/roster"
      />
    );
    expect(screen.getByText("5 of 6")).toBeInTheDocument();
    expect(screen.getByText("1 away")).toBeInTheDocument();
    expect(screen.getByText("Full")).toBeInTheDocument();
    expect(screen.getByText("Sat 19 Dec")).toBeInTheDocument();
    const notes = screen.getAllByRole("status").map((n) => n.textContent);
    expect(notes).toContain("Showing 12 of 20 departments.");
    expect(notes).toContain("One department could not be read.");
  });

  it("says when no one is rostered", () => {
    render(
      <RosterGaps
        load={{
          ok: true,
          value: {
            date: "2026-12-19",
            departmentsTotal: 1,
            failed: 0,
            rows: [],
          },
        }}
        rosterHref="/x"
      />
    );
    expect(screen.getByText("No shifts today")).toBeInTheDocument();
  });
});
