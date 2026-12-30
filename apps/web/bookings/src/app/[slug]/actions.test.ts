import { ResponseError } from "@barrelsgd/api-client";
import type { BookingInput } from "@barrelsgd/bookings-web/lib/booking-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  confirmEmailCode as confirmCode,
  confirmWaitlistCode as confirmWaitlistCodeApi,
  createBooking,
  getAvailability,
  joinWaitlist as joinWaitlistApi,
  requestEmailCode as requestCode,
  requestWaitlistCode as requestWaitlistCodeApi,
} from "@/lib/booking-api";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import {
  confirmEmailCode,
  confirmWaitlistCode,
  joinWaitlist,
  loadSlots,
  requestEmailCode,
  requestWaitlistCode,
  submitBooking,
} from "./actions";

vi.mock("@/lib/booking-api", () => ({
  getAvailability: vi.fn(),
  createBooking: vi.fn(),
  requestEmailCode: vi.fn(),
  confirmEmailCode: vi.fn(),
  confirmWaitlistCode: vi.fn(),
  joinWaitlist: vi.fn(),
  requestWaitlistCode: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const SLUG = "sea-salt-spa";

const input: BookingInput = {
  idempotencyKey: "11111111-1111-4111-8111-111111111111",
  serviceId: "5d6c0a52-7c12-4c53-9e0f-9d8f2b2f6c10",
  startsAt: "2027-01-05T13:30:00Z",
  name: " Ada Lovelace ",
  email: "ada@example.com",
  phone: "",
  notes: "",
  marketingConsent: false,
  website: "",
  turnstileToken: "",
};

function apiError(status: number, detail: string) {
  return new ResponseError({
    data: { detail },
    status,
    statusText: "",
    request: new Request("http://api.test/x"),
    response: new Response(null, { status }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getSession).mockResolvedValue(null);
});

describe("submitBooking", () => {
  it("refuses a malformed slug without calling the API", async () => {
    expect(await submitBooking("Not A Slug", input)).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(createBooking).not.toHaveBeenCalled();
  });

  it("sends the trimmed request for the slug with the idempotency key", async () => {
    vi.mocked(createBooking).mockResolvedValue({
      booking: {} as never,
      manage_token: "tok",
      manage_url: null,
    });
    const outcome = await submitBooking(SLUG, input);

    expect(outcome).toEqual({
      ok: true,
      data: { booking: {}, manageToken: "tok" },
    });
    expect(createBooking).toHaveBeenCalledWith(
      SLUG,
      {
        service_id: input.serviceId,
        starts_at: input.startsAt,
        customer_name: "Ada Lovelace",
        customer_email: "ada@example.com",
        marketing_consent: false,
      },
      input.idempotencyKey,
      undefined
    );
  });

  it("asks for a reminder to book again only when the box was ticked", async () => {
    vi.mocked(createBooking).mockResolvedValue({
      booking: {} as never,
      manage_token: "tok",
      manage_url: null,
    });
    await submitBooking(SLUG, { ...input, rebookReminder: true });
    expect(createBooking).toHaveBeenLastCalledWith(
      SLUG,
      expect.objectContaining({ rebook_reminder: true }),
      input.idempotencyKey,
      undefined
    );

    await submitBooking(SLUG, { ...input, rebookReminder: false });
    expect(vi.mocked(createBooking).mock.lastCall?.[1]).not.toHaveProperty(
      "rebook_reminder"
    );
  });

  it("passes the Turnstile token and a filled honeypot through for the API to judge", async () => {
    vi.mocked(createBooking).mockResolvedValue({
      booking: {} as never,
      manage_token: "tok",
      manage_url: null,
    });
    await submitBooking(SLUG, {
      ...input,
      turnstileToken: " cf-token ",
      website: "http://spam.example",
    });
    expect(createBooking).toHaveBeenCalledWith(
      SLUG,
      expect.objectContaining({
        turnstile_token: "cf-token",
        website: "http://spam.example",
      }),
      input.idempotencyKey,
      undefined
    );
  });

  it("sends the email proof and the signed-in bearer, with the same idempotency key", async () => {
    vi.mocked(getSession).mockResolvedValue({
      accessToken: "access-1",
      email: "ada@example.com",
      fullName: "Ada",
      name: "Ada",
      userId: "user-1",
    });
    vi.mocked(createBooking).mockResolvedValue({
      booking: {} as never,
      manage_token: "tok",
      manage_url: null,
    });
    await submitBooking(SLUG, { ...input, emailProof: "proof-1" });
    expect(createBooking).toHaveBeenCalledWith(
      SLUG,
      expect.objectContaining({ email_proof: "proof-1" }),
      input.idempotencyKey,
      "access-1"
    );
  });

  it("books as a visitor and reports it when the session lookup fails", async () => {
    const fault = new Error("auth api down");
    vi.mocked(getSession).mockRejectedValue(fault);
    vi.mocked(createBooking).mockResolvedValue({
      booking: {} as never,
      manage_token: "tok",
      manage_url: null,
    });
    const outcome = await submitBooking(SLUG, input);
    expect(outcome.ok).toBe(true);
    expect(reportError).toHaveBeenCalledWith(fault, "bookings-public-session");
    expect(vi.mocked(createBooking).mock.calls[0]?.[3]).toBeUndefined();
  });

  it("rejects a bad idempotency key or email before any call", async () => {
    expect(
      await submitBooking(SLUG, { ...input, idempotencyKey: "short" })
    ).toMatchObject({ ok: false, code: "invalid" });
    expect(
      await submitBooking(SLUG, { ...input, email: "not-an-email" })
    ).toMatchObject({ ok: false, code: "invalid" });
    expect(createBooking).not.toHaveBeenCalled();
  });

  it("maps a taken slot to slot_taken", async () => {
    vi.mocked(createBooking).mockRejectedValue(
      apiError(409, "Slot is no longer available")
    );
    expect(await submitBooking(SLUG, input)).toMatchObject({
      ok: false,
      code: "slot_taken",
    });
  });

  it("rethrows a non-API fault so a retry keeps the same key", async () => {
    vi.mocked(createBooking).mockRejectedValue(new Error("network down"));
    await expect(submitBooking(SLUG, input)).rejects.toHaveProperty(
      "message",
      "network down"
    );
  });
});

describe("add-ons", () => {
  const ADD_ON = "7a6c0a52-7c12-4c53-9e0f-9d8f2b2f0001";
  const ADD_ON_2 = "7a6c0a52-7c12-4c53-9e0f-9d8f2b2f0002";

  it("asks for times with the add-on ids", async () => {
    vi.mocked(getAvailability).mockResolvedValue({
      timezone: "America/Grenada",
      slots: [],
    } as never);
    await loadSlots(SLUG, input.serviceId, "2027-01-05", [ADD_ON, ADD_ON_2]);
    expect(getAvailability).toHaveBeenCalledWith(
      SLUG,
      input.serviceId,
      "2027-01-05",
      undefined,
      [ADD_ON, ADD_ON_2]
    );
  });

  it("refuses more than five, or ids that are not uuids, without calling the API", async () => {
    const six = Array.from(
      { length: 6 },
      (_, n) => `7a6c0a52-7c12-4c53-9e0f-9d8f2b2f000${n}`
    );
    expect(
      await loadSlots(SLUG, input.serviceId, "2027-01-05", six)
    ).toMatchObject({ ok: false, code: "invalid" });
    expect(
      await loadSlots(SLUG, input.serviceId, "2027-01-05", ["x"])
    ).toMatchObject({ ok: false, code: "invalid" });
    expect(getAvailability).not.toHaveBeenCalled();
  });

  it("passes the API's amount due and code requirement on with the times", async () => {
    vi.mocked(getAvailability).mockResolvedValue({
      timezone: "America/Grenada",
      slots: [],
      due_at_booking_minor: 4500,
      email_code_required: true,
    } as never);
    expect(
      await loadSlots(SLUG, input.serviceId, "2027-01-05", [ADD_ON])
    ).toEqual({
      ok: true,
      data: {
        timezone: "America/Grenada",
        dueAtBookingMinor: 4500,
        emailCodeRequired: true,
        slots: [],
      },
    });
  });

  it("sends the add-ons with the emailed-code request", async () => {
    vi.mocked(requestCode).mockResolvedValue({
      required: true,
      expires_in_seconds: 600,
    } as never);
    await requestEmailCode(SLUG, {
      addOnIds: [ADD_ON],
      email: "ada@example.com",
      serviceId: input.serviceId,
      startsAt: input.startsAt,
      turnstileToken: "",
    });
    expect(requestCode).toHaveBeenCalledWith(
      SLUG,
      expect.objectContaining({ add_on_ids: [ADD_ON] }),
      undefined
    );
  });

  it("sends add_on_ids when booking, and none when none were chosen", async () => {
    vi.mocked(createBooking).mockResolvedValue({
      booking: {} as never,
      manage_token: "tok",
      manage_url: null,
    });
    await submitBooking(SLUG, { ...input, addOnIds: [ADD_ON] });
    expect(createBooking).toHaveBeenLastCalledWith(
      SLUG,
      expect.objectContaining({ add_on_ids: [ADD_ON] }),
      input.idempotencyKey,
      undefined
    );
    await submitBooking(SLUG, { ...input, addOnIds: [] });
    expect(vi.mocked(createBooking).mock.calls[1]?.[1]).not.toHaveProperty(
      "add_on_ids"
    );
  });

  it("refuses six add-ons when booking", async () => {
    const six = Array.from(
      { length: 6 },
      (_, n) => `7a6c0a52-7c12-4c53-9e0f-9d8f2b2f000${n}`
    );
    expect(
      await submitBooking(SLUG, { ...input, addOnIds: six })
    ).toMatchObject({ ok: false, code: "invalid" });
    expect(createBooking).not.toHaveBeenCalled();
  });

  it("maps the 422 for switched-off add-ons to a plain recovery message", async () => {
    vi.mocked(createBooking).mockRejectedValue(
      apiError(422, "This business does not offer add-ons")
    );
    expect(
      await submitBooking(SLUG, { ...input, addOnIds: [ADD_ON] })
    ).toMatchObject({ ok: false, code: "add_ons_unavailable" });
  });
});

describe("loadSlots", () => {
  it("rejects bad ids and days", async () => {
    expect(await loadSlots(SLUG, "nope", "2027-01-05")).toMatchObject({
      ok: false,
      code: "invalid",
    });
    expect(getAvailability).not.toHaveBeenCalled();
  });

  it("returns the slots for the business", async () => {
    vi.mocked(getAvailability).mockResolvedValue({
      timezone: "America/Grenada",
      slots: [
        {
          starts_at: "2027-01-05T13:30:00Z",
          ends_at: "2027-01-05T14:30:00Z",
          provider_id: "p",
        },
      ],
    } as never);
    const outcome = await loadSlots(SLUG, input.serviceId, "2027-01-05");
    expect(getAvailability).toHaveBeenCalledWith(
      SLUG,
      input.serviceId,
      "2027-01-05",
      undefined,
      []
    );
    expect(outcome).toEqual({
      ok: true,
      data: {
        timezone: "America/Grenada",
        slots: [
          {
            starts_at: "2027-01-05T13:30:00Z",
            ends_at: "2027-01-05T14:30:00Z",
          },
        ],
      },
    });
  });
});

describe("requestEmailCode", () => {
  const request = {
    serviceId: input.serviceId,
    startsAt: input.startsAt,
    email: " ada@example.com ",
    turnstileToken: " cf-token ",
  };

  it("refuses a malformed slug and bad input before any call", async () => {
    expect(await requestEmailCode("Not A Slug", request)).toMatchObject({
      code: "not_found",
    });
    expect(
      await requestEmailCode(SLUG, { ...request, email: "nope" })
    ).toMatchObject({ code: "invalid" });
    expect(requestCode).not.toHaveBeenCalled();
  });

  it("sends the trimmed request with the Turnstile token and the signed-in bearer", async () => {
    vi.mocked(getSession).mockResolvedValue({
      accessToken: "access-1",
      email: "ada@example.com",
      fullName: "Ada",
      name: "Ada",
      userId: "user-1",
    });
    vi.mocked(requestCode).mockResolvedValue({
      required: true,
      expires_in_seconds: 600,
    });
    const outcome = await requestEmailCode(SLUG, request);

    expect(outcome).toEqual({
      ok: true,
      data: { required: true, expiresInSeconds: 600 },
    });
    expect(requestCode).toHaveBeenCalledWith(
      SLUG,
      {
        service_id: input.serviceId,
        starts_at: input.startsAt,
        customer_email: "ada@example.com",
        turnstile_token: "cf-token",
      },
      "access-1"
    );
  });

  it("passes required:false through", async () => {
    vi.mocked(requestCode).mockResolvedValue({ required: false });
    expect(await requestEmailCode(SLUG, request)).toEqual({
      ok: true,
      data: { required: false, expiresInSeconds: 0 },
    });
  });

  it("maps a send limit and an outage to calm failures", async () => {
    vi.mocked(requestCode).mockRejectedValueOnce(apiError(429, "Too many"));
    expect(await requestEmailCode(SLUG, request)).toMatchObject({
      ok: false,
      code: "code_limited",
    });
    vi.mocked(requestCode).mockRejectedValueOnce(apiError(503, "down"));
    expect(await requestEmailCode(SLUG, request)).toMatchObject({
      ok: false,
      code: "code_unavailable",
    });
  });

  it("rethrows a non-API fault", async () => {
    vi.mocked(requestCode).mockRejectedValue(new Error("network down"));
    await expect(requestEmailCode(SLUG, request)).rejects.toHaveProperty(
      "message",
      "network down"
    );
  });
});

describe("confirmEmailCode", () => {
  const confirm = {
    code: "123456",
    serviceId: input.serviceId,
    startsAt: input.startsAt,
    email: "ada@example.com",
  };

  it("rejects a malformed code before any call", async () => {
    expect(
      await confirmEmailCode(SLUG, { ...confirm, code: "12ab56" })
    ).toMatchObject({ code: "invalid" });
    expect(confirmCode).not.toHaveBeenCalled();
  });

  it("returns the proof", async () => {
    vi.mocked(confirmCode).mockResolvedValue({
      proof: "proof-1",
      expires_in_seconds: 900,
    });
    expect(await confirmEmailCode(SLUG, confirm)).toEqual({
      ok: true,
      data: { proof: "proof-1", expiresInSeconds: 900 },
    });
    expect(confirmCode).toHaveBeenCalledWith(SLUG, {
      service_id: input.serviceId,
      starts_at: input.startsAt,
      customer_email: "ada@example.com",
      code: "123456",
    });
  });

  it("maps a wrong code and a lockout", async () => {
    vi.mocked(confirmCode).mockRejectedValueOnce(apiError(400, "not right"));
    expect(await confirmEmailCode(SLUG, confirm)).toMatchObject({
      ok: false,
      code: "code_rejected",
    });
    vi.mocked(confirmCode).mockRejectedValueOnce(apiError(429, "locked"));
    expect(await confirmEmailCode(SLUG, confirm)).toMatchObject({
      ok: false,
      code: "code_locked",
    });
  });
});

describe("untyped browser input", () => {
  // Server Action arguments are whatever the client sends, not their TS types.
  const bad = {
    ...input,
    email: 42,
    code: {},
    turnstileToken: ["x"],
    phone: null,
  } as never;

  it("answers a non-string field with the normal validation failure", async () => {
    await expect(submitBooking(SLUG, bad)).resolves.toMatchObject({
      code: "invalid",
    });
    await expect(requestEmailCode(SLUG, bad)).resolves.toMatchObject({
      code: "invalid",
    });
    await expect(confirmEmailCode(SLUG, bad)).resolves.toMatchObject({
      code: "invalid",
    });
    await expect(submitBooking(SLUG, null as never)).resolves.toMatchObject({
      code: "invalid",
    });
  });
});

describe("a paused business", () => {
  function paused() {
    return new ResponseError({
      data: {
        detail: "This business is not taking online bookings right now",
        code: "BUSINESS_PAUSED",
      },
      status: 409,
      statusText: "",
      request: new Request("http://api.test/x"),
      response: new Response(null, { status: 409 }),
    });
  }
  const DAY = "2027-01-05";

  it("is told apart from other conflicts on availability, email-code and create", async () => {
    vi.mocked(getAvailability).mockRejectedValue(paused());
    vi.mocked(requestCode).mockRejectedValue(paused());
    vi.mocked(createBooking).mockRejectedValue(paused());
    expect(await loadSlots(SLUG, input.serviceId, DAY)).toMatchObject({
      ok: false,
      code: "paused",
    });
    expect(
      await requestEmailCode(SLUG, {
        email: input.email,
        serviceId: input.serviceId,
        startsAt: input.startsAt,
        turnstileToken: "",
      })
    ).toMatchObject({ ok: false, code: "paused" });
    expect(await submitBooking(SLUG, input)).toMatchObject({
      ok: false,
      code: "paused",
    });
  });
});

describe("waitlist actions", () => {
  const SERVICE = "5d6c0a52-7c12-4c53-9e0f-9d8f2b2f6c10";
  const DAY = "2027-01-05";

  beforeEach(() => {
    vi.mocked(getSession).mockResolvedValue(null);
  });

  it("requests a code through the client with the service, day and trimmed email", async () => {
    vi.mocked(requestWaitlistCodeApi).mockResolvedValue({
      required: true,
      expires_in_seconds: 900,
    });
    const outcome = await requestWaitlistCode(SLUG, {
      day: DAY,
      email: "  ada@example.com ",
      serviceId: SERVICE,
      turnstileToken: "token-1",
    });
    expect(outcome).toEqual({
      ok: true,
      data: { required: true, expiresInSeconds: 900 },
    });
    expect(requestWaitlistCodeApi).toHaveBeenCalledWith(
      SLUG,
      {
        service_id: SERVICE,
        wanted_on: DAY,
        customer_email: "ada@example.com",
        turnstile_token: "token-1",
      },
      undefined
    );
  });

  it("refuses a malformed day before any call", async () => {
    const outcome = await requestWaitlistCode(SLUG, {
      day: "5 Jan",
      email: "ada@example.com",
      serviceId: SERVICE,
      turnstileToken: "token-1",
    });
    expect(outcome).toMatchObject({ ok: false, code: "invalid" });
    expect(requestWaitlistCodeApi).not.toHaveBeenCalled();
  });

  it("confirms a code and returns the single-use proof", async () => {
    vi.mocked(confirmWaitlistCodeApi).mockResolvedValue({
      proof: "proof-1",
      expires_in_seconds: 900,
    });
    const outcome = await confirmWaitlistCode(SLUG, {
      code: "123456",
      day: DAY,
      email: "ada@example.com",
      serviceId: SERVICE,
    });
    expect(outcome).toEqual({
      ok: true,
      data: { proof: "proof-1", expiresInSeconds: 900 },
    });
    expect(confirmWaitlistCodeApi).toHaveBeenCalledWith(SLUG, {
      service_id: SERVICE,
      wanted_on: DAY,
      customer_email: "ada@example.com",
      code: "123456",
    });
  });

  it("joins with the window, the chosen person and the proof", async () => {
    vi.mocked(joinWaitlistApi).mockResolvedValue({
      id: "7d1c0a52-7c12-4c53-9e0f-9d8f2b2f6c11",
      service_id: SERVICE,
      wanted_on: DAY,
      window: "morning",
      provider_id: null,
    });
    const outcome = await joinWaitlist(SLUG, {
      customerEmail: "ada@example.com",
      customerName: " Ada Lovelace ",
      customerPhone: "",
      day: DAY,
      emailProof: "proof-1",
      providerId: "",
      serviceId: SERVICE,
      turnstileToken: "token-1",
      website: "",
      window: "morning",
    });
    expect(outcome).toEqual({ ok: true, data: { day: DAY } });
    expect(joinWaitlistApi).toHaveBeenCalledWith(
      SLUG,
      expect.objectContaining({
        service_id: SERVICE,
        wanted_on: DAY,
        window: "morning",
        provider_id: null,
        customer_name: "Ada Lovelace",
        customer_email: "ada@example.com",
        customer_phone: null,
        email_proof: "proof-1",
        turnstile_token: "token-1",
      }),
      undefined
    );
    expect(joinWaitlistApi).toHaveBeenCalledWith(
      SLUG,
      expect.not.objectContaining({ website: expect.anything() }),
      undefined
    );
  });

  it("maps WAITLIST_FULL to plain words and keeps other faults out of the result", async () => {
    vi.mocked(joinWaitlistApi).mockRejectedValue(
      apiError(409, "WAITLIST_FULL")
    );
    const outcome = await joinWaitlist(SLUG, {
      customerEmail: "ada@example.com",
      customerName: "Ada",
      customerPhone: null,
      day: DAY,
      emailProof: "proof-1",
      providerId: null,
      serviceId: SERVICE,
      turnstileToken: "token-1",
      website: "",
      window: "any",
    });
    expect(outcome).toMatchObject({ ok: false, code: "full" });
  });

  it("does not call the API for an unknown business", async () => {
    const outcome = await requestWaitlistCode("Not A Slug!", {
      day: DAY,
      email: "ada@example.com",
      serviceId: SERVICE,
      turnstileToken: "",
    });
    expect(outcome).toMatchObject({ ok: false, code: "not_found" });
    expect(requestWaitlistCodeApi).not.toHaveBeenCalled();
  });
});
