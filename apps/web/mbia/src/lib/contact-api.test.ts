import { ResponseError } from "@barrelsgd/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const contactSendSiteContactMessage = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());

vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  contactSendSiteContactMessage,
}));
vi.mock("@/lib/report-error", () => ({ reportError }));

import { submitContact } from "./contact-api";

const API = "https://api.example.test";

const input = {
  name: "Jane Reader",
  email: "jane@example.test",
  subject: "General enquiry" as const,
  message: "I would like to ask about parking.",
};

function responseError(status: number) {
  return new ResponseError({
    data: {},
    status,
    statusText: "",
    contentType: undefined,
    request: new Request(API),
    response: new Response(null, { status }),
  });
}

function rejectWith(error: unknown) {
  contactSendSiteContactMessage.mockReturnValue({
    unwrap: () => Promise.reject(error),
  });
}

beforeEach(() => {
  contactSendSiteContactMessage.mockReset();
  reportError.mockReset();
});

describe("submitContact", () => {
  it("sends the message to the build-time API origin for the mbia site", async () => {
    contactSendSiteContactMessage.mockReturnValue({
      unwrap: () => Promise.resolve({ ok: true }),
    });
    const result = await submitContact({
      apiUrl: API,
      input: { ...input, turnstileToken: "token-1" },
    });
    expect(result).toEqual({ ok: true });
    expect(contactSendSiteContactMessage).toHaveBeenCalledWith({
      baseURL: API,
      path: { site_key: "mbia" },
      body: { ...input, turnstile_token: "token-1" },
    });
  });

  it("sends no token when the visitor did not solve the check", async () => {
    contactSendSiteContactMessage.mockReturnValue({
      unwrap: () => Promise.resolve({ ok: true }),
    });
    await submitContact({ apiUrl: API, input });
    const [options] = contactSendSiteContactMessage.mock.calls[0] as [
      { body: Record<string, unknown> },
    ];
    expect(options.body.turnstile_token).toBeUndefined();
    expect(options.body).not.toHaveProperty("site");
  });

  it.each([
    [400, "Verification failed. Please try again."],
    [422, "Please check your details and try again."],
    [404, "Contact messages are not available right now."],
    [429, "Too many messages. Please try again shortly."],
  ])("answers a %i refusal without reporting it", async (status, message) => {
    rejectWith(responseError(status));
    expect(await submitContact({ apiUrl: API, input })).toEqual({
      ok: false,
      message,
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([500, 503])(
    "reports a %i and says the message was not sent",
    async (status) => {
      rejectWith(responseError(status));
      const result = await submitContact({ apiUrl: API, input });
      expect(result).toEqual({
        ok: false,
        message: "We could not send your message. Please try again later.",
      });
      expect(reportError).toHaveBeenCalledOnce();
    }
  );

  it("throws a network failure to the caller", async () => {
    rejectWith(new TypeError("Failed to fetch"));
    await expect(submitContact({ apiUrl: API, input })).rejects.toThrow(
      "Failed to fetch"
    );
  });
});
