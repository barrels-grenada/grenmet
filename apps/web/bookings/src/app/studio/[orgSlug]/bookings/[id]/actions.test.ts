import type { MembershipRole } from "@barrelsgd/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, BOOKING_ID, ORG_ID, session } from "@/test/studio";

const reportError = vi.hoisted(() => vi.fn());
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/studio-api", () => ({
  cancelBooking: vi.fn(),
  confirmBooking: vi.fn(),
  declineBooking: vi.fn(),
  findOrganisation: vi.fn(),
  getBusinessTimezone: vi.fn(),
  markCompleted: vi.fn(),
  markDepositReceived: vi.fn(),
  getBooking: vi.fn(),
  markNoShow: vi.fn(),
  recordManualDeposit: vi.fn(),
  recordWipayRefund: vi.fn(),
  rescheduleBooking: vi.fn(),
  undoDepositReceived: vi.fn(),
}));

import { getSession } from "@/lib/session";
import {
  cancelBooking,
  confirmBooking,
  declineBooking,
  findOrganisation,
  getBooking,
  getBusinessTimezone,
  markCompleted,
  markDepositReceived,
  markNoShow,
  recordManualDeposit,
  recordWipayRefund,
  rescheduleBooking,
  undoDepositReceived,
} from "@/lib/studio-api";
import {
  cancelBookingAction,
  completeBookingAction,
  confirmBookingAction,
  declineBookingAction,
  markDepositReceivedAction,
  noShowBookingAction,
  recordDepositAction,
  recordWipayRefundAction,
  rescheduleBookingAction,
  undoDepositReceivedAction,
} from "./actions";

const REACHED = { gets_mail: true };
const OK = { customer: REACHED, events: [] } as never;
/** The address on the booking is not in use any more. */
const NOT_REACHED = { customer: { gets_mail: false }, events: [] } as never;
const NOT_MAILED =
  "No mail went to the customer: we have no address in use for them. Tell them yourself.";
const SLUG = "sea-salt";
const IDLE = { status: "idle" } as const;

function org(role: MembershipRole) {
  vi.mocked(findOrganisation).mockResolvedValue({
    id: ORG_ID,
    name: "Sea Salt Spa",
    slug: SLUG,
    role,
  });
}

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSession).mockResolvedValue(session);
  org("admin");
});

describe("booking actions", () => {
  it("confirms for an admin with the organisation from the server", async () => {
    vi.mocked(confirmBooking).mockResolvedValue(OK);
    const result = await confirmBookingAction(SLUG, BOOKING_ID);
    expect(result).toEqual({
      status: "success",
      message: "Booking confirmed.",
    });
    expect(confirmBooking).toHaveBeenCalledWith("tok", ORG_ID, BOOKING_ID);
    expect(revalidatePath).toHaveBeenCalledWith(`/studio/${SLUG}/agenda`);
    expect(revalidatePath).toHaveBeenCalledWith(
      `/studio/${SLUG}/bookings/${BOOKING_ID}`
    );
  });

  it("says a request paid afterwards is accepted, what happens next and the way out", async () => {
    vi.mocked(confirmBooking).mockResolvedValue({
      customer: REACHED,
      events: [],
      status: "pending_payment",
      deposit_payment_link: true,
    } as never);
    expect(await confirmBookingAction(SLUG, BOOKING_ID)).toEqual({
      status: "success",
      message:
        "Request accepted. The customer was emailed to pay; the booking is confirmed when the payment arrives and released if it does not. To take the acceptance back, use Cancel booking.",
    });
  });

  it("says plainly when it was accepted without an online pay link", async () => {
    vi.mocked(confirmBooking).mockResolvedValue({
      customer: REACHED,
      events: [],
      status: "pending_payment",
      deposit_payment_link: false,
    } as never);
    expect(await confirmBookingAction(SLUG, BOOKING_ID)).toEqual({
      status: "success",
      message:
        "Accepted, but the online payment link could not be created. Tell the customer how to pay.",
    });
  });

  it("says so when accepting confirmed it because online payment was off", async () => {
    vi.mocked(confirmBooking).mockResolvedValue({
      customer: REACHED,
      events: [],
      status: "confirmed",
      accepted_without_payment: true,
      deposit_payment_link: false,
    } as never);
    expect(await confirmBookingAction(SLUG, BOOKING_ID)).toEqual({
      status: "success",
      message:
        "Confirmed. Online payment is not on for this business any more, so the customer was not asked to pay. Agree how the deposit is paid, then use Mark deposit received once it is.",
    });
  });

  it("keeps the request pending and says to retry when the payment could not start", async () => {
    vi.mocked(confirmBooking).mockRejectedValue(
      apiError(409, {
        detail:
          "The payment could not be started, so the request is still pending. Try Confirm again in a moment.",
      })
    );
    expect(await confirmBookingAction(SLUG, BOOKING_ID)).toMatchObject({
      status: "error",
      nextStep:
        "The request is still pending. Press Confirm again; if it keeps failing, cancel the request.",
    });
  });

  it("shows the API's own words on a second accept, not a generic failure", async () => {
    vi.mocked(confirmBooking).mockRejectedValue(
      apiError(409, {
        detail: "This request is already accepted and is waiting for payment",
      })
    );
    expect(await confirmBookingAction(SLUG, BOOKING_ID)).toMatchObject({
      status: "error",
      message: "This request is already accepted and is waiting for payment",
      nextStep:
        "The customer still has to pay. To take the acceptance back, use Cancel booking.",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("says why a request too close to its start cannot take an online payment", async () => {
    const detail =
      "Too close to the start to take an online payment. Cancel the request, or let the customer book a later time.";
    vi.mocked(confirmBooking).mockRejectedValue(apiError(409, { detail }));
    expect(await confirmBookingAction(SLUG, BOOKING_ID)).toMatchObject({
      status: "error",
      message: detail,
    });
  });

  it("also refreshes the business layout so the waiting count follows", async () => {
    vi.mocked(confirmBooking).mockResolvedValue(OK);
    await confirmBookingAction(SLUG, BOOKING_ID);
    expect(revalidatePath).toHaveBeenCalledWith(`/studio/${SLUG}`, "layout");
  });

  it("lets an owner act too", async () => {
    org("owner");
    vi.mocked(markCompleted).mockResolvedValue(OK);
    expect((await completeBookingAction(SLUG, BOOKING_ID)).status).toBe(
      "success"
    );
  });

  it("refuses a member before any call", async () => {
    org("member");
    const result = await confirmBookingAction(SLUG, BOOKING_ID);
    expect(result).toMatchObject({
      status: "error",
      kind: "forbidden",
      message: "You need admin access to change bookings.",
    });
    expect(confirmBooking).not.toHaveBeenCalled();
  });

  it("sends a signed-out person to sign in and keeps the page", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    await expect(confirmBookingAction(SLUG, BOOKING_ID)).rejects.toMatchObject({
      message: expect.stringContaining("NEXT_REDIRECT /signin?returnTo="),
    });
    expect(confirmBooking).not.toHaveBeenCalled();
  });

  it("sends an ended token (401 from the API) to sign in", async () => {
    vi.mocked(markNoShow).mockRejectedValue(apiError(401));
    await expect(noShowBookingAction(SLUG, BOOKING_ID)).rejects.toMatchObject({
      message: expect.stringContaining("NEXT_REDIRECT /signin?returnTo="),
    });
  });

  it("says admin access is needed on a 403 from the API", async () => {
    vi.mocked(confirmBooking).mockRejectedValue(apiError(403));
    const result = await confirmBookingAction(SLUG, BOOKING_ID);
    expect(result).toMatchObject({
      status: "error",
      kind: "forbidden",
      message: "You need admin access to change bookings.",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("explains a 409 and refreshes the screens", async () => {
    vi.mocked(confirmBooking).mockRejectedValue(apiError(409));
    const result = await confirmBookingAction(SLUG, BOOKING_ID);
    expect(result).toMatchObject({ status: "error", kind: "conflict" });
    expect(revalidatePath).toHaveBeenCalledWith(
      `/studio/${SLUG}/bookings/${BOOKING_ID}`
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("answers a double submit (the second sees a 409) without reporting it", async () => {
    vi.mocked(markNoShow)
      .mockResolvedValueOnce(OK)
      .mockRejectedValueOnce(apiError(409));
    const first = await noShowBookingAction(SLUG, BOOKING_ID);
    const second = await noShowBookingAction(SLUG, BOOKING_ID);
    expect(first.status).toBe("success");
    expect(second).toMatchObject({ status: "error", kind: "conflict" });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure and returns a fallback", async () => {
    const boom = new Error("network down");
    vi.mocked(confirmBooking).mockRejectedValue(boom);
    const result = await confirmBookingAction(SLUG, BOOKING_ID);
    expect(result).toMatchObject({ status: "error", kind: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(boom, "studio");
  });

  it("reports a 5xx from the API", async () => {
    const error = apiError(503);
    vi.mocked(markNoShow).mockRejectedValue(error);
    await noShowBookingAction(SLUG, BOOKING_ID);
    expect(reportError).toHaveBeenCalledWith(error, "studio");
  });

  it("404s an unknown business and a malformed id without calling the API", async () => {
    vi.mocked(findOrganisation).mockResolvedValue(null);
    expect(await confirmBookingAction(SLUG, BOOKING_ID)).toMatchObject({
      kind: "not_found",
    });
    expect(await confirmBookingAction(SLUG, "not-a-uuid")).toMatchObject({
      kind: "not_found",
    });
    expect(await confirmBookingAction("../x", BOOKING_ID)).toMatchObject({
      kind: "not_found",
    });
    expect(confirmBooking).not.toHaveBeenCalled();
  });
});

describe("a customer no mail can reach", () => {
  const change = form({ date: "2027-01-05", reason: "Ill", time: "09:30" });

  beforeEach(() => {
    vi.mocked(getBusinessTimezone).mockResolvedValue("America/Grenada");
    vi.mocked(cancelBooking).mockResolvedValue(NOT_REACHED);
    vi.mocked(confirmBooking).mockResolvedValue(NOT_REACHED);
    vi.mocked(declineBooking).mockResolvedValue(NOT_REACHED);
    vi.mocked(rescheduleBooking).mockResolvedValue(NOT_REACHED);
    vi.mocked(markNoShow).mockResolvedValue(NOT_REACHED);
  });

  it.each([
    [
      "Booking cancelled.",
      () => cancelBookingAction(SLUG, BOOKING_ID, IDLE, change),
    ],
    [
      "Request declined.",
      () => declineBookingAction(SLUG, BOOKING_ID, IDLE, change),
    ],
    [
      "Booking moved.",
      () => rescheduleBookingAction(SLUG, BOOKING_ID, IDLE, change),
    ],
    ["Booking confirmed.", () => confirmBookingAction(SLUG, BOOKING_ID)],
  ])("%s And staff are told to tell them", async (done, act) => {
    expect(await act()).toEqual({
      status: "success",
      warning: true,
      message: `${done} ${NOT_MAILED}`,
    });
  });

  it("does not speak of mail where none is sent anyway", async () => {
    expect(await noShowBookingAction(SLUG, BOOKING_ID)).toEqual({
      status: "success",
      message: "Marked as a no-show.",
    });
  });

  it("does not say they were asked to pay", async () => {
    vi.mocked(confirmBooking).mockResolvedValue({
      customer: { gets_mail: false },
      events: [],
      status: "pending_payment",
      deposit_payment_link: true,
    } as never);
    const result = await confirmBookingAction(SLUG, BOOKING_ID);
    expect(result).toMatchObject({ status: "success", warning: true });
    expect("message" in result && result.message).toContain(
      "the customer was not asked to pay"
    );
  });
});

describe("decline", () => {
  it("sends the trimmed reason", async () => {
    vi.mocked(declineBooking).mockResolvedValue(OK);
    const result = await declineBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ reason: "  Fully booked  " })
    );
    expect(result.status).toBe("success");
    expect(declineBooking).toHaveBeenCalledWith(
      "tok",
      ORG_ID,
      BOOKING_ID,
      "Fully booked"
    );
  });

  it("needs a reason", async () => {
    const result = await declineBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ reason: "   " })
    );
    expect(result).toMatchObject({ status: "error", kind: "invalid" });
    expect(declineBooking).not.toHaveBeenCalled();
  });
});

describe("cancel", () => {
  it("rejects a missing or over-long reason", async () => {
    for (const reason of ["", "x".repeat(301)]) {
      const result = await cancelBookingAction(
        SLUG,
        BOOKING_ID,
        IDLE,
        form({ reason })
      );
      expect(result).toMatchObject({ status: "error", kind: "invalid" });
    }
    expect(cancelBooking).not.toHaveBeenCalled();
  });

  it.each([
    ["no choice offered", {}, undefined],
    ["follow the policy", { refundChoice: "policy" }, undefined],
    ["refund", { refundChoice: "refund" }, true],
    ["keep", { refundChoice: "keep" }, false],
  ] as const)("sends refund_deposit for %s", async (_name, fields, sent) => {
    vi.mocked(cancelBooking).mockResolvedValue(OK);
    await cancelBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ reason: "Ill", ...fields })
    );
    expect(cancelBooking).toHaveBeenCalledWith("tok", ORG_ID, BOOKING_ID, {
      reason: "Ill",
      ...(sent === undefined ? {} : { refundDeposit: sent }),
    });
  });

  it("rejects an unknown refund choice", async () => {
    const result = await cancelBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ reason: "Ill", refundChoice: "double" })
    );
    expect(result).toMatchObject({ status: "error", kind: "invalid" });
    expect(cancelBooking).not.toHaveBeenCalled();
  });

  it("shows the friendly message when the reason field is missing", async () => {
    const result = await cancelBookingAction(SLUG, BOOKING_ID, IDLE, form({}));
    expect(result).toMatchObject({
      message: "Give a reason; the customer sees it in their email.",
    });
  });

  it("warns when the deposit refund failed", async () => {
    vi.mocked(cancelBooking).mockResolvedValue({
      customer: REACHED,
      events: [{ note: "Deposit refund failed; refund it by hand" }],
    } as never);
    const result = await cancelBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ reason: "Ill", refundChoice: "refund" })
    );
    expect(result).toEqual({
      status: "success",
      warning: true,
      message:
        "Booking cancelled. The deposit refund failed; refund it by hand.",
    });
  });

  it("warns on a failed refund after a decline too", async () => {
    vi.mocked(declineBooking).mockResolvedValue({
      customer: REACHED,
      events: [{ note: "Deposit refund failed; refund it by hand" }],
    } as never);
    const result = await declineBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ reason: "Full" })
    );
    expect(result).toMatchObject({ status: "success", warning: true });
  });

  it("does not warn when the refund went through", async () => {
    vi.mocked(cancelBooking).mockResolvedValue({
      customer: REACHED,
      events: [{ note: "Deposit refunded" }],
    } as never);
    const result = await cancelBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ reason: "Ill" })
    );
    expect(result).toEqual({
      status: "success",
      message: "Booking cancelled.",
    });
  });

  it("ignores an organisation id smuggled into the form", async () => {
    vi.mocked(cancelBooking).mockResolvedValue(OK);
    await cancelBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ reason: "Ill", organisationId: "other-org" })
    );
    expect(vi.mocked(cancelBooking).mock.calls[0]?.[1]).toBe(ORG_ID);
  });
});

describe("recordDepositAction", () => {
  const KEY = "99999999-9999-4999-8999-999999999999";
  const run = (values: Record<string, string> = {}) =>
    recordDepositAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ method: "cash", reference: "R-1", idempotencyKey: KEY, ...values })
    );

  it("records with the key, the method and the organisation from the server", async () => {
    vi.mocked(recordManualDeposit).mockResolvedValue(OK);
    expect(await run({ amount: "1" })).toEqual({
      status: "success",
      message: "Deposit recorded.",
    });
    expect(recordManualDeposit).toHaveBeenCalledWith(
      "tok",
      ORG_ID,
      BOOKING_ID,
      KEY,
      { method: "cash", reference: "R-1" }
    );
    expect(revalidatePath).toHaveBeenCalledWith(
      `/studio/${SLUG}/bookings/${BOOKING_ID}`
    );
  });

  it("refuses a member before any call", async () => {
    org("member");
    expect(await run()).toMatchObject({ status: "error", kind: "forbidden" });
    expect(recordManualDeposit).not.toHaveBeenCalled();
  });

  it("rejects an unknown method and a bad key before any call", async () => {
    expect(await run({ method: "bitcoin" })).toMatchObject({
      status: "error",
      kind: "invalid",
    });
    expect(await run({ idempotencyKey: "nope" })).toMatchObject({
      status: "error",
      kind: "invalid",
    });
    expect(recordManualDeposit).not.toHaveBeenCalled();
  });

  it("sends a signed-out person to sign in", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    await expect(run()).rejects.toMatchObject({
      message: expect.stringContaining("NEXT_REDIRECT /signin?returnTo="),
    });
  });

  it.each([
    ["This booking has no deposit to record", "no deposit"],
    [
      "That payment does not belong to this booking",
      "could not be recorded by hand",
    ],
    [
      "The deposit payment does not match the booking's deposit",
      "could not be recorded by hand",
    ],
    ["The deposit could not be started", "could not be recorded by hand"],
    ["A closed booking cannot take a deposit", "closed"],
    ["The deposit has already been paid", "already been paid"],
    [
      "The deposit is being paid online; that payment must expire or fail first",
      "card payment is still open",
    ],
    [
      "The card payment for this deposit has failed or expired, so it cannot",
      "book again",
    ],
  ])("explains the 409 %s", async (detail, expected) => {
    vi.mocked(recordManualDeposit).mockRejectedValue(apiError(409, { detail }));
    const result = await run();
    expect(result).toMatchObject({ status: "error", kind: "conflict" });
    expect(JSON.stringify(result)).toContain(expected);
    expect(revalidatePath).toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("does not refresh for an idempotency 409", async () => {
    vi.mocked(recordManualDeposit).mockRejectedValue(
      apiError(409, {
        detail:
          "This Idempotency-Key was already used with a different request",
      })
    );
    await run();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("names the payments entitlement on a 403 about it", async () => {
    vi.mocked(recordManualDeposit).mockRejectedValue(
      apiError(403, { detail: "This organisation is not entitled to this app" })
    );
    expect(await run()).toMatchObject({
      kind: "forbidden",
      message: expect.stringContaining("isn't set up"),
    });
  });

  it("reports a server fault as unavailable", async () => {
    vi.mocked(recordManualDeposit).mockRejectedValue(apiError(503));
    expect(await run()).toMatchObject({ kind: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(expect.anything(), "studio");
  });

  it("keeps the key for an in-progress 409 (kind unavailable) and does not refresh", async () => {
    vi.mocked(recordManualDeposit).mockRejectedValue(
      apiError(409, {
        detail:
          "A request with this key is still being processed; retry shortly",
      })
    );
    expect(await run()).toMatchObject({
      status: "error",
      kind: "unavailable",
      message: expect.stringContaining("still being processed"),
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("treats a timeout as unavailable and reports it", async () => {
    vi.mocked(recordManualDeposit).mockRejectedValue(
      new DOMException("timed out", "TimeoutError")
    );
    expect(await run()).toMatchObject({ kind: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(expect.anything(), "studio");
  });
});

describe("rescheduleBookingAction", () => {
  beforeEach(() => {
    vi.mocked(getBusinessTimezone).mockResolvedValue("America/Grenada");
  });

  it("reads the new time on the business's clock and tells staff the customer is emailed", async () => {
    vi.mocked(rescheduleBooking).mockResolvedValue(OK);
    const result = await rescheduleBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ date: "2027-01-05", time: "09:30" })
    );
    expect(result).toEqual({
      status: "success",
      message: "Booking moved. The customer has been emailed.",
    });
    // 09:30 in Grenada (UTC-4) is 13:30 UTC; the zone comes from the server.
    expect(rescheduleBooking).toHaveBeenCalledWith(
      "tok",
      ORG_ID,
      BOOKING_ID,
      "2027-01-05T13:30:00.000Z"
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/studio/${SLUG}/agenda`);
  });

  it("refuses a bad date or time before any call", async () => {
    for (const values of [
      { date: "", time: "09:30" },
      { date: "2027-02-31", time: "09:30" },
      { date: "2027-01-05", time: "25:00" },
    ]) {
      const result = await rescheduleBookingAction(
        SLUG,
        BOOKING_ID,
        IDLE,
        form(values)
      );
      expect(result).toMatchObject({ status: "error", kind: "invalid" });
    }
    expect(rescheduleBooking).not.toHaveBeenCalled();
  });

  it("refuses a member before any call", async () => {
    org("member");
    const result = await rescheduleBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ date: "2027-01-05", time: "09:30" })
    );
    expect(result).toMatchObject({ status: "error", kind: "forbidden" });
    expect(rescheduleBooking).not.toHaveBeenCalled();
  });

  it("says the time is taken on a 409 and refreshes the screens", async () => {
    vi.mocked(rescheduleBooking).mockRejectedValue(apiError(409));
    const result = await rescheduleBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ date: "2027-01-05", time: "09:30" })
    );
    expect(result).toMatchObject({
      status: "error",
      kind: "conflict",
      message: "That time is not free, or the booking has changed.",
    });
    expect(revalidatePath).toHaveBeenCalledWith(
      `/studio/${SLUG}/bookings/${BOOKING_ID}`
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("says a time in the past is not accepted on a 422", async () => {
    vi.mocked(rescheduleBooking).mockRejectedValue(apiError(422));
    const result = await rescheduleBookingAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ date: "2020-01-05", time: "09:30" })
    );
    expect(result).toMatchObject({ status: "error", kind: "invalid" });
  });

  it("sends a signed-out person to sign in", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    await expect(
      rescheduleBookingAction(
        SLUG,
        BOOKING_ID,
        IDLE,
        form({ date: "2027-01-05", time: "09:30" })
      )
    ).rejects.toMatchObject({
      message: expect.stringContaining("NEXT_REDIRECT /signin?returnTo="),
    });
  });
});

describe("deposit paid to the business, marked received (#1869)", () => {
  beforeEach(() => {
    vi.mocked(getBusinessTimezone).mockResolvedValue("America/Grenada");
  });

  const mark = (values: Record<string, string> = {}) =>
    markDepositReceivedAction(
      SLUG,
      BOOKING_ID,
      IDLE,
      form({ method: "cash", reference: "", receivedAt: "", ...values })
    );

  it("sends the method and reference, and leaves the time out for now", async () => {
    vi.mocked(markDepositReceived).mockResolvedValue(OK);
    expect(
      await mark({ method: "bank_transfer", reference: " TX-9 " })
    ).toEqual({
      status: "success",
      message: "Deposit received.",
    });
    expect(markDepositReceived).toHaveBeenCalledWith(
      "tok",
      ORG_ID,
      BOOKING_ID,
      { method: "bank_transfer", reference: "TX-9" }
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/studio/${SLUG}/agenda`);
  });

  it("reads a time on the business's clock and sends it in UTC", async () => {
    vi.mocked(markDepositReceived).mockResolvedValue(OK);
    await mark({ receivedAt: "2027-01-05T09:30" });
    // 09:30 in Grenada (UTC-4) is 13:30 UTC.
    expect(markDepositReceived).toHaveBeenCalledWith(
      "tok",
      ORG_ID,
      BOOKING_ID,
      { method: "cash", receivedAt: "2027-01-05T13:30:00.000Z" }
    );
  });

  it("refuses a member before any call", async () => {
    org("member");
    expect(await mark()).toMatchObject({ status: "error", kind: "forbidden" });
    expect(markDepositReceived).not.toHaveBeenCalled();
  });

  it("rejects an unknown method, a bad time or a long reference before any call", async () => {
    expect(await mark({ method: "cheque" })).toMatchObject({
      status: "error",
      kind: "invalid",
    });
    expect(await mark({ receivedAt: "tomorrow" })).toMatchObject({
      status: "error",
      kind: "invalid",
    });
    expect(await mark({ reference: "x".repeat(101) })).toMatchObject({
      status: "error",
      kind: "invalid",
    });
    expect(markDepositReceived).not.toHaveBeenCalled();
  });

  it("says a time in the future is not accepted, with the API's code", async () => {
    vi.mocked(markDepositReceived).mockRejectedValue(
      apiError(422, { code: "DEPOSIT_RECEIVED_IN_FUTURE" })
    );
    expect(await mark({ receivedAt: "2099-01-05T09:30" })).toEqual({
      status: "error",
      kind: "invalid",
      message: "The time the deposit arrived cannot be in the future.",
      nextStep: "Choose an earlier time, or leave it empty to use now.",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    [
      "NO_BUSINESS_DEPOSIT",
      "This booking has no deposit paid to the business.",
    ],
    [
      "BOOKING_NOT_OPEN",
      "This booking is cancelled, declined or marked no-show, so its deposit cannot be marked received.",
    ],
    ["DEPOSIT_ALREADY_RECEIVED", "This deposit is already marked received."],
  ])(
    "maps %s to plain words and refreshes the screens",
    async (code, message) => {
      vi.mocked(markDepositReceived).mockRejectedValue(apiError(409, { code }));
      expect(await mark()).toMatchObject({
        status: "error",
        kind: "conflict",
        message,
      });
      expect(revalidatePath).toHaveBeenCalledWith(
        `/studio/${SLUG}/bookings/${BOOKING_ID}`
      );
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("falls back to the shared wording for a 409 without a known code", async () => {
    vi.mocked(markDepositReceived).mockRejectedValue(apiError(409, {}));
    expect(await mark()).toMatchObject({
      status: "error",
      kind: "conflict",
      message:
        "This booking has already changed (it may already be cancelled or finished).",
    });
  });

  it("reports a server fault and says it could not be saved", async () => {
    vi.mocked(markDepositReceived).mockRejectedValue(apiError(500));
    expect(await mark()).toMatchObject({
      status: "error",
      kind: "unavailable",
      message: "We could not save that change.",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("undoes a receipt for an admin and says the deposit is due again", async () => {
    vi.mocked(undoDepositReceived).mockResolvedValue(OK);
    expect(await undoDepositReceivedAction(SLUG, BOOKING_ID, IDLE)).toEqual({
      status: "success",
      message: "Deposit receipt undone. The deposit is due again.",
    });
    expect(undoDepositReceived).toHaveBeenCalledWith("tok", ORG_ID, BOOKING_ID);
  });

  it("refuses an undo by a member before any call", async () => {
    org("member");
    expect(
      await undoDepositReceivedAction(SLUG, BOOKING_ID, IDLE)
    ).toMatchObject({ status: "error", kind: "forbidden" });
    expect(undoDepositReceived).not.toHaveBeenCalled();
  });

  it("says there is nothing to undo when no receipt is marked", async () => {
    vi.mocked(undoDepositReceived).mockRejectedValue(
      apiError(409, { code: "DEPOSIT_NOT_RECEIVED" })
    );
    expect(
      await undoDepositReceivedAction(SLUG, BOOKING_ID, IDLE)
    ).toMatchObject({
      status: "error",
      kind: "conflict",
      message:
        "This deposit is not marked received, so there is nothing to undo.",
    });
  });
});

describe("record a WiPay refund action", () => {
  const INTENT = "44444444-4444-4444-8444-444444444444";
  const record = (values: Record<string, string> = {}) =>
    recordWipayRefundAction(
      SLUG,
      BOOKING_ID,
      INTENT,
      IDLE,
      form({
        amount: "53.50",
        wipayReference: "WP-1",
        refundedOn: "2027-01-05",
        reason: "Customer cancelled",
        ...values,
      })
    );

  beforeEach(() => {
    org("admin");
    vi.mocked(getBooking).mockResolvedValue(OK);
  });

  it("turns dollars and cents into minor units and records the refund", async () => {
    vi.mocked(recordWipayRefund).mockResolvedValue({} as never);
    expect(await record()).toEqual({
      status: "success",
      message: "WiPay refund recorded.",
    });
    expect(recordWipayRefund).toHaveBeenCalledWith("tok", ORG_ID, INTENT, {
      amountMinor: 5350,
      wipayReference: "WP-1",
      refundedOn: "2027-01-05",
      reason: "Customer cancelled",
    });
  });

  it("reads whole dollars as cents and a single decimal as tenths", async () => {
    vi.mocked(recordWipayRefund).mockResolvedValue({} as never);
    await record({ amount: "53" });
    await record({ amount: "53.5" });
    expect(
      vi.mocked(recordWipayRefund).mock.calls.map((call) => call[3].amountMinor)
    ).toEqual([5300, 5350]);
  });

  it("refuses an amount that is not dollars and cents, or is zero, before any call", async () => {
    for (const amount of ["fifty", "0.00", "-5", "1.234"]) {
      const result = await record({ amount });
      expect(result).toMatchObject({ status: "error", kind: "invalid" });
    }
    expect(recordWipayRefund).not.toHaveBeenCalled();
  });

  it("refuses a WiPay reference with spaces before any call", async () => {
    const result = await record({ wipayReference: "WP 1" });
    expect(result).toMatchObject({ status: "error", kind: "invalid" });
    expect(recordWipayRefund).not.toHaveBeenCalled();
  });

  it.each([
    [
      409,
      "That WiPay reference is already recorded with another amount or day.",
      "That WiPay reference is already recorded with another amount or day.",
    ],
    [
      409,
      "That WiPay reference is already recorded on another payment",
      "That WiPay reference is already recorded on another payment of this business.",
    ],
    [
      409,
      "Only a WiPay payment has its refund recorded here; other payments are refunded through the refund route",
      "Only a WiPay payment has its refund recorded here.",
    ],
    [
      422,
      "The refund date cannot be in the future",
      "The day the refund was made cannot be in the future.",
    ],
    [
      422,
      "Only 500 minor units can still be refunded on this payment",
      "That amount is more than what is left to refund on this payment.",
    ],
  ])(
    'shows the %i refusal "%s" in its own words, and does not report it as saved',
    async (status, apiDetail, message) => {
      vi.mocked(recordWipayRefund).mockRejectedValue(
        apiError(status, { detail: apiDetail })
      );
      expect(await record()).toMatchObject({ status: "error", message });
    }
  );
});
