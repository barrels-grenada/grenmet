// @vitest-environment node

import { ResponseError } from "@barrelsgd/api-client";
import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const contactSendMyDataRequest = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());

vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  contactSendMyDataRequest,
}));
const readSessionCookie = vi.hoisted(() => vi.fn());
const exchangeSessionForAccessToken = vi.hoisted(() => vi.fn());
const isSameOrigin = vi.hoisted(() => vi.fn());

vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  exchangeSessionForAccessToken,
  isSameOrigin,
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/env", () => ({
  env: {
    AUTH_API_URL: "http://api.test",
    TRUSTED_WEB_SECRET: "trusted-web-secret-01",
    VISITOR_IP_PROXY_HOPS: 1,
  },
}));
vi.mock("@/lib/report-error", () => ({ reportError }));

import { POST } from "./route";

const valid = {
  organisation: "University of Somewhere",
  purpose: "Rainfall trends for a flood study.",
  parameters: ["rainfall", "temperature"],
  stations: "Maurice Bishop International Airport",
  periodStart: "2000-01-01",
  periodEnd: "2020-12-31",
  dataFormat: "csv",
  intendedUse: "academic",
  consent: true,
  account: "ada",
};

function request(body: unknown) {
  return new Request("https://gms.example.test/api/data-request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function responseError(status: number) {
  return new ResponseError({
    data: {},
    status,
    statusText: "",
    contentType: undefined,
    request: new Request("https://api.example.test"),
    response: new Response(null, { status }),
  });
}

beforeEach(() => {
  contactSendMyDataRequest.mockReset();
  reportError.mockReset();
  isSameOrigin.mockReset().mockReturnValue(true);
  readSessionCookie.mockReset().mockResolvedValue("session-secret");
  exchangeSessionForAccessToken
    .mockReset()
    .mockResolvedValue({ access_token: "access-1", user: { id: "ada" } });
});

describe("POST /api/data-request", () => {
  it("maps a valid request to the FastAPI body", async () => {
    contactSendMyDataRequest.mockReturnValue({
      unwrap: () => Promise.resolve({ ok: true }),
    });
    const response = await POST(request(valid));
    expect(response.status).toBe(202);
    expect(contactSendMyDataRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          organisation: "University of Somewhere",
          period_start: "2000-01-01",
          period_end: "2020-12-31",
          data_format: "csv",
          intended_use: "academic",
          consent: true,
        }),
      })
    );
  });

  it("rejects invalid input without calling FastAPI", async () => {
    for (const body of [
      "not json",
      {},
      { ...valid, consent: false },
      { ...valid, parameters: [] },
      { ...valid, periodStart: "2021-01-01", periodEnd: "2020-01-01" },
    ]) {
      const response = await POST(request(body));
      expect(response.status).toBe(400);
    }
    expect(contactSendMyDataRequest).not.toHaveBeenCalled();
  });

  it("sends the account's access token and no name or email", async () => {
    contactSendMyDataRequest.mockReturnValue({
      unwrap: () => Promise.resolve({ ok: true }),
    });
    await POST(request({ ...valid, name: "Someone Else", email: "x@y.test" }));
    const call = contactSendMyDataRequest.mock.calls[0]?.[0] as {
      body: Record<string, unknown>;
      client: { getConfig: () => { headers: Record<string, string> } };
    };
    expect(call.client.getConfig().headers.Authorization).toBe(
      "Bearer access-1"
    );
    expect(call.body).not.toHaveProperty("name");
    expect(call.body).not.toHaveProperty("email");
  });

  it("sends a request from a form that shows the signed-in account", async () => {
    contactSendMyDataRequest.mockReturnValue({
      unwrap: () => Promise.resolve({ ok: true }),
    });
    const response = await POST(request({ ...valid, account: "ada" }));
    expect(response.status).toBe(202);
    const call = contactSendMyDataRequest.mock.calls[0]?.[0] as {
      body: Record<string, unknown>;
    };
    expect(call.body).not.toHaveProperty("account");
  });

  it("answers 409 for a form that shows another account, and sends nothing", async () => {
    const response = await POST(request({ ...valid, account: "grace" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("Nothing was sent"),
    });
    expect(contactSendMyDataRequest).not.toHaveBeenCalled();
  });

  it("answers 409 for a page that does not say whose form it is", async () => {
    const response = await POST(request({ ...valid, account: undefined }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("opened before an update"),
    });
    expect(contactSendMyDataRequest).not.toHaveBeenCalled();
  });

  it("answers 403 for a cross-origin request, and calls nothing", async () => {
    isSameOrigin.mockReturnValue(false);
    const response = await POST(request(valid));
    expect(response.status).toBe(403);
    expect(readSessionCookie).not.toHaveBeenCalled();
    expect(contactSendMyDataRequest).not.toHaveBeenCalled();
  });

  it("forwards the visitor address so the rate limit keys on the visitor", async () => {
    contactSendMyDataRequest.mockReturnValue({
      unwrap: () => Promise.resolve({ ok: true }),
    });
    await POST(
      new Request("https://gms.example.test/api/data-request", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.7",
        },
        body: JSON.stringify(valid),
      })
    );
    const call = contactSendMyDataRequest.mock.calls[0]?.[0] as {
      client: { getConfig: () => { headers: Record<string, string> } };
    };
    const headers = call.client.getConfig().headers;
    expect(headers.Authorization).toBe("Bearer access-1");
    expect(Object.values(headers).join(" ")).toContain("203.0.113.7");
  });

  it("answers 401 sign-in required without a session, and calls nothing", async () => {
    readSessionCookie.mockResolvedValue(null);
    const response = await POST(request(valid));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ signInRequired: true });
    expect(contactSendMyDataRequest).not.toHaveBeenCalled();
  });

  it("answers 401 when the session has ended", async () => {
    exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(401, "expired")
    );
    const response = await POST(request(valid));
    expect(response.status).toBe(401);
    expect(contactSendMyDataRequest).not.toHaveBeenCalled();
  });

  it("answers 401 when FastAPI refuses the token", async () => {
    contactSendMyDataRequest.mockReturnValue({
      unwrap: () => Promise.reject(responseError(401)),
    });
    expect((await POST(request(valid))).status).toBe(401);
  });

  it("passes rate limiting through as 429", async () => {
    contactSendMyDataRequest.mockReturnValue({
      unwrap: () => Promise.reject(responseError(429)),
    });
    expect((await POST(request(valid))).status).toBe(429);
  });

  it("reports unexpected failures and answers 502", async () => {
    contactSendMyDataRequest.mockReturnValue({
      unwrap: () => Promise.reject(responseError(500)),
    });
    expect((await POST(request(valid))).status).toBe(502);
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("POST /api/data-request body guards", () => {
  const url = "https://gms.example.test/api/data-request";

  it("refuses a body over the cap with 413 and sends nothing", async () => {
    const response = await POST(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...valid, filler: "x".repeat(40_000) }),
      })
    );
    expect(response.status).toBe(413);
    expect(contactSendMyDataRequest).not.toHaveBeenCalled();
  });

  it("refuses a content type that is not JSON with 415", async () => {
    const response = await POST(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify(valid),
      })
    );
    expect(response.status).toBe(415);
    expect(contactSendMyDataRequest).not.toHaveBeenCalled();
  });
});
