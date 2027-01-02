import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { readProof, api, reportError } = vi.hoisted(() => ({
  readProof: vi.fn(),
  api: vi.fn(),
  reportError: vi.fn(),
}));
vi.mock("@/lib/closed-account-cookie", () => ({ readProof }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  authApiFetchResponse: api,
}));
vi.mock("@/lib/report-error", () => ({ reportError }));
const closing = {
  email: "ann@example.com",
  restorableUntil: "2027-01-31T02:30:00Z",
};
const origin = "https://auth.example.com";
function request(from = origin, signal?: AbortSignal) {
  return new Request(`${origin}/restore/export`, {
    method: "POST",
    headers: {
      origin: from,
      host: "auth.example.com",
      "content-type": "application/json",
    },
    body: JSON.stringify({ ...closing, format: "html", proof: "ignored" }),
    signal,
  });
}
function post(from = origin) {
  return POST(request(from));
}
beforeEach(() => {
  vi.resetAllMocks();
  readProof.mockResolvedValue("cookie-proof");
});
it("rejects another site before reading the cookie", async () => {
  expect((await post("https://else.example.com")).status).toBe(403);
  expect(readProof).not.toHaveBeenCalled();
});
it("rejects a different closing or an expired cookie", async () => {
  readProof.mockResolvedValue(null);
  expect((await post()).status).toBe(400);
  expect(api).not.toHaveBeenCalled();
});
it("sends only the attachment for the closing shown", async () => {
  api.mockResolvedValue(
    new Response("page", {
      headers: {
        "content-type": "text/html",
        "content-disposition": "attachment; filename=page.html",
        "set-cookie": "bad",
      },
    })
  );
  const incoming = request();
  const result = await POST(incoming);
  expect(readProof).toHaveBeenCalledWith(closing);
  expect(api).toHaveBeenCalledWith(
    {},
    "/auth/closed-account/export",
    expect.objectContaining({
      body: { proof: "cookie-proof", format: "html" },
      method: "POST",
    })
  );
  expect(api.mock.calls[0]?.[2].signal).toBe(incoming.signal);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(result.headers.get("content-disposition")).toContain("attachment");
  expect(result.headers.get("x-content-type-options")).toBe("nosniff");
  expect(result.headers.has("set-cookie")).toBe(false);
  expect(await result.text()).toBe("page");
});
it.each(["request body", "upstream request", "attachment"])(
  "does not report a browser abort during the %s",
  async (stage) => {
    const controller = new AbortController();
    let incoming = request(origin, controller.signal);
    const abort = () => {
      controller.abort(new Error("Browser disconnected"));
      return incoming.signal.reason;
    };
    if (stage === "request body") {
      const init = {
        body: new ReadableStream({
          pull(stream) {
            abort();
            stream.error(
              Object.assign(new Error("aborted"), { code: "ECONNRESET" })
            );
          },
        }),
        duplex: "half",
        headers: incoming.headers,
        method: "POST",
        signal: controller.signal,
      };
      incoming = new Request(incoming.url, init);
    } else if (stage === "upstream request") {
      api.mockImplementation(() => Promise.reject(abort()));
    } else {
      api.mockResolvedValue(
        new Response(
          new ReadableStream({
            pull(stream) {
              stream.error(abort());
            },
          }),
          {
            headers: {
              "content-type": "text/html",
              "content-disposition": "attachment; filename=page.html",
            },
          }
        )
      );
    }

    expect((await POST(incoming)).status).toBe(499);
    expect(reportError).not.toHaveBeenCalled();
  }
);

it("reports an upstream timeout even if the browser has also left", async () => {
  const controller = new AbortController();
  const incoming = request(origin, controller.signal);
  api.mockImplementation(() => {
    controller.abort();
    return Promise.reject(
      new DOMException("The operation timed out.", "TimeoutError")
    );
  });

  expect((await POST(incoming)).status).toBe(502);
  expect(reportError).toHaveBeenCalledOnce();
});
it("keeps the wait but drops the error body", async () => {
  api.mockRejectedValue(
    Object.assign(new AuthApiError(429, "private"), { retryAfter: "3600" })
  );
  const result = await post();
  expect(result.status).toBe(429);
  expect(result.headers.get("retry-after")).toBe("3600");
  expect(await result.text()).toBe("");
});
it.each([4096, 4097])(
  "counts streamed bytes with a short declared length (%i)",
  async (size) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(4095));
        controller.enqueue(new Uint8Array(size - 4095));
        controller.close();
      },
    });
    const init = {
      method: "POST",
      headers: { origin, host: "auth.example.com", "content-length": "1" },
      body,
      duplex: "half",
    };
    expect((await POST(new Request(origin, init))).status).toBe(
      size === 4096 ? 422 : 413
    );
    expect(readProof).not.toHaveBeenCalled();
  }
);

it.each([400, 404, 409, 429])("passes through refusal %i", async (status) => {
  api.mockRejectedValue(new AuthApiError(status, "private"));
  expect((await post()).status).toBe(status);
  // Nothing of the API's answer goes into the report.
  expect(reportError.mock.calls).toEqual(
    status === 404
      ? [
          [
            new Error("Closed account download not found"),
            "auth-restore-export",
          ],
        ]
      : []
  );
});

it.each(["failure", "wrong type"])(
  "reports %s without the address or proof",
  async (kind) => {
    const secret = `${closing.email} cookie-proof`;
    if (kind === "failure") api.mockRejectedValue(new Error(secret));
    else api.mockResolvedValue(new Response(secret));
    expect((await post()).status).toBe(502);
    expect(reportError).toHaveBeenCalledTimes(1);
    const report = JSON.stringify(reportError.mock.calls, (_, value) =>
      value instanceof Error ? { ...value, message: value.message } : value
    );
    expect(report).not.toContain(closing.email);
    expect(report).not.toContain("cookie-proof");
  }
);
