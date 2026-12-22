import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadPayroll } from "../load-payroll";
import type { PayrollAccess } from "../payroll-access";
import { PayPeriodIssue } from "./pay-period-issue";

vi.mock("server-only", () => ({}));
vi.mock("../load-payroll", () => ({ loadPayroll: vi.fn() }));
vi.mock("../payroll-step-up", () => ({
  PayrollStepUpForm: () => <span>code form</span>,
}));
vi.mock("./pay-period-issue-view", () => ({
  PayPeriodIssueView: (props: {
    canApprove: boolean;
    preparedByCaller: boolean;
    status: string;
  }) => (
    <p>
      view {props.status} approve:{String(props.canApprove)} own:
      {String(props.preparedByCaller)}
    </p>
  ),
}));

const NO_ACCESS = /No access to pay summary and issue approval/u;
const ACCESS: PayrollAccess = {
  canReadAmounts: true,
  canApprove: false,
  canConfirmTables: false,
  canExport: false,
  canManageRates: false,
  canPrepare: false,
  canReadSelf: false,
};
const DETAIL = {
  state: "ready" as const,
  data: { prepared_by_caller: true, period: { status: "DRAFT" } },
};
const SUMMARY = { state: "ready" as const, data: {} };

/** The component reads the period first, then the summary. */
function reads(detail: unknown, summary: unknown) {
  vi.mocked(loadPayroll)
    .mockResolvedValueOnce(detail as never)
    .mockResolvedValueOnce(summary as never);
}

async function show(access: PayrollAccess = ACCESS) {
  render(
    await PayPeriodIssue({
      access,
      periodId: "p1",
      securityUrl: "https://auth.example/security",
    })
  );
}

beforeEach(() => {
  vi.mocked(loadPayroll).mockClear();
});

describe("PayPeriodIssue", () => {
  it("does not even request pay figures without the amounts permission", async () => {
    await show({ ...ACCESS, canReadAmounts: false });
    expect(screen.getByText(NO_ACCESS)).toBeTruthy();
    expect(loadPayroll).not.toHaveBeenCalled();
  });

  it("asks for a code when either read needs step-up", async () => {
    reads(DETAIL, { state: "step_up" });
    await show();
    expect(screen.getByText("Confirm it's you")).toBeTruthy();
    expect(screen.queryByText("view", { exact: false })).toBeNull();
  });

  it("asks for two-step verification when a read needs it", async () => {
    reads({ state: "mfa" }, SUMMARY);
    await show();
    expect(screen.getByText("Two-step verification is needed")).toBeTruthy();
  });

  it.each(["forbidden", "not_found"])(
    "shows no access when the summary is %s",
    async (state) => {
      reads(DETAIL, { state });
      await show();
      expect(screen.getByText(NO_ACCESS)).toBeTruthy();
    }
  );

  it.each([
    [{ state: "step_up" }, "Confirm it's you"],
    [{ state: "forbidden" }, "No access to pay summary and issue approval"],
  ])(
    "does not show figures when the period read is %o",
    async (detail, text) => {
      reads(detail, SUMMARY);
      await show();
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.queryByText("view", { exact: false })).toBeNull();
    }
  );

  it("passes approval rights on for a period someone else prepared", async () => {
    reads(
      { ...DETAIL, data: { ...DETAIL.data, prepared_by_caller: false } },
      SUMMARY
    );
    await show({ ...ACCESS, canApprove: true });
    expect(screen.getByText("view DRAFT approve:true own:false")).toBeTruthy();
  });

  it("passes the period and the person's rights to the issue view", async () => {
    reads(DETAIL, SUMMARY);
    await show();
    expect(screen.getByText("view DRAFT approve:false own:true")).toBeTruthy();
  });
});
