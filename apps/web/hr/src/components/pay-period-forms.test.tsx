import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { changePayPeriodAction } from "@/app/[orgSlug]/payroll/actions";
import { OrganisationPage } from "@/components/organisation-page";
import { PeriodChangeForm } from "@/components/pay-period-forms";

vi.mock("@/app/[orgSlug]/payroll/actions", () => ({
  addPayLineAction: vi.fn(),
  changePayPeriodAction: vi.fn(),
  createPayCalendarAction: vi.fn(),
  openPayPeriodAction: vi.fn(),
  removePayLineAction: vi.fn(),
  returnPayPeriodAction: vi.fn(),
}));

it("asks for the code where it is and keeps the tick", async () => {
  vi.mocked(changePayPeriodAction).mockResolvedValue({
    code: true,
    message: "Enter a new code below.",
    status: "error",
  });
  render(
    <OrganisationPage account="me">
      <PeriodChangeForm
        change="issue"
        label="Approve for issue"
        period={{ orgSlug: "gaa", periodId: "p", sentAt: "" }}
        tick="I looked at the pay"
      >
        Payslips can be issued after this.
      </PeriodChangeForm>
    </OrganisationPage>
  );
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  fireEvent.click(screen.getByLabelText("I looked at the pay"));
  fireEvent.submit(screen.getByRole("form", { hidden: true }));
  fireEvent.change(await screen.findByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  expect(screen.getByLabelText("I looked at the pay")).toBeChecked();
  fireEvent.submit(screen.getByRole("form", { hidden: true }));
  await vi.waitFor(() =>
    expect(changePayPeriodAction).toHaveBeenCalledTimes(2)
  );
  const last = vi.mocked(changePayPeriodAction).mock.calls[1]?.[1];
  expect(last?.get("step_up_code")).toBe("123456");
});
