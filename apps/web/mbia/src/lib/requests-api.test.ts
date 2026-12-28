import { ResponseError } from "@barrelsgd/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  requestsLookUpRequestStatus: vi.fn(),
  requestsGetRequestForms: vi.fn(),
  requestsSendRequest: vi.fn(),
}));
const reportError = vi.hoisted(() => vi.fn());

vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  ...client,
}));
vi.mock("@/lib/report-error", () => ({ reportError }));

import { loadRequestForms, lookUpRequest, sendRequest } from "./requests-api";

const API = "https://api.example.test";
const LOOKUP = {
  reference: "REQ-2222-2222-2222",
  email: "jane@example.test",
};
const BODY = {
  request_key: "6f0c2f0e-6a0e-4a57-9d55-0d6a4c5b7a10",
  retention_days: 180,
  name: "Jane Reader",
  email: "jane@example.test",
  details: {
    kind: "feedback" as const,
    type: "feedback" as const,
    message: "A long enough message.",
  },
};

function failing(status: number, data: unknown = {}) {
  const error = new ResponseError({
    data,
    status,
    statusText: "",
    contentType: undefined,
    request: new Request(API),
    response: new Response(null, { status }),
  });
  return { unwrap: () => Promise.reject(error) };
}

function answering(data: unknown) {
  return { unwrap: () => Promise.resolve(data) };
}

beforeEach(() => {
  for (const mock of [...Object.values(client), reportError]) {
    mock.mockReset();
  }
});

describe("requests API", () => {
  it("sends to the airport's site at the build-time origin", async () => {
    const received = { reference: LOOKUP.reference };
    client.requestsSendRequest.mockReturnValue(answering(received));
    expect(await sendRequest(API, BODY)).toEqual({ ok: true, data: received });
    expect(client.requestsSendRequest).toHaveBeenCalledWith({
      baseURL: API,
      path: { site_key: "mbia" },
      body: BODY,
      signal: expect.any(AbortSignal),
    });
  });

  it("stops waiting after the time limit and says so", async () => {
    const limit = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(limit.signal);
    const lost = {
      unwrap: () => {
        limit.abort();
        return Promise.reject(new DOMException("too slow", "TimeoutError"));
      },
    };
    client.requestsSendRequest.mockReturnValue(lost);
    client.requestsLookUpRequestStatus.mockReturnValue(lost);
    expect(await sendRequest(API, BODY)).toMatchObject({
      ok: false,
      message: expect.stringContaining("taking too long"),
    });
    expect(await lookUpRequest(API, LOOKUP)).toMatchObject({
      ok: false,
      message: expect.stringContaining("taking too long"),
    });
    expect(reportError).not.toHaveBeenCalled();
    timeout.mockRestore();
  });

  it("reads a site without requests as no forms, and lets a fault through", async () => {
    client.requestsGetRequestForms.mockReturnValue(failing(404));
    expect(await loadRequestForms(API)).toBeNull();
    client.requestsGetRequestForms.mockReturnValue(failing(500));
    await expect(loadRequestForms(API)).rejects.toThrow();
  });

  it.each([400, 404, 409, 422, 429])(
    "explains a %i without reporting it",
    async (status) => {
      client.requestsSendRequest.mockReturnValue(failing(status));
      expect(await sendRequest(API, BODY)).toMatchObject({ ok: false });
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("asks the form to check its airports only when the airport was refused", async () => {
    const detail = "Choose one of the airports";
    client.requestsSendRequest.mockReturnValue(failing(422, { detail }));
    expect(await sendRequest(API, BODY)).toMatchObject({
      ok: false,
      checkAirports: true,
    });
    // The body was refused before the request was looked at.
    client.requestsSendRequest.mockReturnValue(
      failing(422, {
        errors: [
          {
            loc: ["body", "details", "feedback", "message"],
            msg: "String should have at least 10 characters",
            type: "string_too_short",
          },
        ],
      })
    );
    expect(await sendRequest(API, BODY)).toEqual({
      ok: false,
      message: "Please check your answers and try again.",
      invalidBody: true,
    });
  });

  it("identifies the date refused at the submission lock", async () => {
    client.requestsSendRequest.mockReturnValue(
      failing(422, {
        detail: "flight_date must be today or in the coming year",
      })
    );
    expect(await sendRequest(API, BODY)).toEqual({
      ok: false,
      message: "Please check your answers and try again.",
      dateField: "flight_date",
    });
  });

  it("says that the form is busy, which is no fault", async () => {
    const message = "The form is busy. Please try again in a minute.";
    client.requestsSendRequest.mockReturnValue(
      failing(503, { detail: message })
    );
    expect(await sendRequest(API, BODY)).toEqual({ ok: false, message });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a fault and says so", async () => {
    client.requestsSendRequest.mockReturnValue(failing(503));
    expect(await sendRequest(API, BODY)).toEqual({
      ok: false,
      message: "Something went wrong on our side. Please try again later.",
      unconfirmed: true,
    });
    expect(reportError).toHaveBeenCalledOnce();
  });

  it("does not say which half of a lookup was wrong", async () => {
    client.requestsLookUpRequestStatus.mockReturnValue(failing(404));
    expect(await lookUpRequest(API, LOOKUP)).toEqual({
      ok: false,
      message: "No request matches this reference and email.",
    });
  });
});
