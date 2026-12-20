import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BOOKING_ID } from "@/test/studio";

const recordWipayRefundAction = vi.hoisted(() => vi.fn());
vi.mock("@/app/studio/[orgSlug]/bookings/[id]/actions", () => ({
  recordWipayRefundAction,
}));

import type { WiPayRefundProps } from "./wipay-refund";
import { WiPayRefund } from "./wipay-refund";

const INTENT_ID = "44444444-4444-4444-8444-444444444444";
const ZONE = "America/Grenada";
const NO_REFUND_API = /WiPay has no refund API/u;
const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/u;

function ui(overrides: Partial<WiPayRefundProps> = {}) {
  return (
    <WiPayRefund
      bookingId={BOOKING_ID}
      currency="XCD"
      intentId={INTENT_ID}
      orgSlug="sea-salt"
      refundableMinor={5300}
      timezone={ZONE}
      {...overrides}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  recordWipayRefundAction.mockResolvedValue({ status: "idle" });
});

describe("record a WiPay refund", () => {
  it("says WiPay has no refund API and offers the refundable amount", () => {
    render(ui());

    expect(
      screen.getByRole("heading", { name: "Record a WiPay refund" })
    ).toBeVisible();
    expect(screen.getByText(NO_REFUND_API)).toBeVisible();
    expect(screen.getByLabelText("Amount refunded (XCD)")).toHaveValue("53.00");
  });

  it("sends the refund to the action with the reference, day, reason and amount", async () => {
    render(ui());

    fireEvent.change(screen.getByLabelText("WiPay reference"), {
      target: { value: "WP-REF-1001" },
    });
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Customer cancelled the booking" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record refund" }));

    await waitFor(() =>
      expect(recordWipayRefundAction).toHaveBeenCalledTimes(1)
    );
    const [orgSlug, bookingId, intentId, , formData] =
      recordWipayRefundAction.mock.calls[0] ?? [];
    expect(orgSlug).toBe("sea-salt");
    expect(bookingId).toBe(BOOKING_ID);
    expect(intentId).toBe(INTENT_ID);
    expect(formData.get("amount")).toBe("53.00");
    expect(formData.get("wipayReference")).toBe("WP-REF-1001");
    expect(formData.get("reason")).toBe("Customer cancelled the booking");
    expect(formData.get("refundedOn")).toMatch(DAY_FORMAT);
  });

  it("announces a saved refund in a status region", async () => {
    recordWipayRefundAction.mockResolvedValue({
      status: "success",
      message: "WiPay refund recorded.",
    });
    render(ui());

    fireEvent.change(screen.getByLabelText("WiPay reference"), {
      target: { value: "WP-REF-1002" },
    });
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Customer cancelled the booking" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record refund" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "WiPay refund recorded."
    );
  });

  it("shows a refusal in an alert", async () => {
    recordWipayRefundAction.mockResolvedValue({
      status: "error",
      kind: "conflict",
      message:
        "That WiPay reference is already recorded with another amount or day.",
      nextStep: "Check the reference in the WiPay dashboard.",
    });
    render(ui());

    fireEvent.change(screen.getByLabelText("WiPay reference"), {
      target: { value: "WP-REF-1003" },
    });
    fireEvent.change(screen.getByLabelText("Reason"), {
      target: { value: "Customer cancelled the booking" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record refund" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "already recorded with another amount or day"
    );
  });

  it("asks for the WiPay reference and a reason before sending", () => {
    render(ui());

    const reference = screen.getByLabelText("WiPay reference");
    expect(reference).toBeRequired();
    expect(screen.getByLabelText("Reason")).toBeRequired();
    expect(screen.getByLabelText("Day the refund was made")).toHaveAttribute(
      "max"
    );
  });
});
