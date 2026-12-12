import { ResponseError } from "@barrelsgd/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const subscriptionsSubscribe = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());

vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  subscriptionsSubscribe,
}));
vi.mock("@/lib/report-error", () => ({ reportError }));

import { submitSubscription } from "./subscribe-api";

const API = "https://api.example.test";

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
  subscriptionsSubscribe.mockReturnValue({
    unwrap: () => Promise.reject(error),
  });
}

beforeEach(() => {
  subscriptionsSubscribe.mockReset();
  reportError.mockReset();
});

describe("submitSubscription", () => {
  it("sends the email to the build-time API origin for the signal list", async () => {
    subscriptionsSubscribe.mockReturnValue({
      unwrap: () => Promise.resolve({ message: "ok" }),
    });
    const result = await submitSubscription({
      apiUrl: API,
      email: "reader@example.test",
      turnstileToken: "t1",
    });
    expect(result).toEqual({ ok: true });
    expect(subscriptionsSubscribe).toHaveBeenCalledWith({
      baseURL: API,
      body: {
        list_key: "signal",
        email: "reader@example.test",
        turnstile_token: "t1",
      },
    });
  });

  it.each([
    [429, "Too many attempts. Please try again in a minute."],
    [400, "Verification failed. Please try again."],
    [422, "Please enter a valid email address."],
  ])(
    "maps a %i answer to a message for the reader",
    async (status, message) => {
      rejectWith(responseError(status));
      const result = await submitSubscription({
        apiUrl: API,
        email: "reader@example.test",
      });
      expect(result).toEqual({ ok: false, message });
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("reports an unexpected API failure and never pretends success", async () => {
    const failure = responseError(500);
    rejectWith(failure);
    const result = await submitSubscription({
      apiUrl: API,
      email: "reader@example.test",
    });
    expect(result).toEqual({
      ok: false,
      message: "Something went wrong. Please try again.",
    });
    expect(reportError).toHaveBeenCalledWith(failure, "signal-subscribe-api");
  });

  it("throws a network failure to the caller", async () => {
    const failure = new TypeError("Failed to fetch");
    rejectWith(failure);
    await expect(
      submitSubscription({ apiUrl: API, email: "reader@example.test" })
    ).rejects.toBe(failure);
  });
});
