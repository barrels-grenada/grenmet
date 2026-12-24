import {
  configureApiClient,
  incidentsCreateNote,
  opslogListEntries,
  opspictureGetPicture,
  client as sharedClient,
} from "@barrelsgd/api-client";
import { afterEach, describe, expect, it, vi } from "vitest";

const incoming = vi.hoisted(() => ({ headers: new Headers() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(incoming.headers),
  cookies: () =>
    Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

import { AuthApiError } from "../../types";
import { requestApiClient } from "../request-api-client";

const config = {
  appName: "test",
  authApiBaseUrl: "http://auth.test",
  authApiPrefix: "/api/v1",
  authAppUrl: "http://app.test",
  sessionCookieName: "grenmet_session",
};

const TIMED_OUT = /did not respond within 5ms/iu;
const anything = {
  "~standard": {
    validate: (value: unknown) => ({ value }),
    vendor: "test",
    version: 1 as const,
  },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubFetch(answer: () => Response = () => json({})) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(answer()));
}

function sent(fetchMock: ReturnType<typeof stubFetch>, call = 0) {
  const [url, init] = fetchMock.mock.calls[call] ?? [];
  return { url: String(url), init, headers: new Headers(init?.headers) };
}

afterEach(() => {
  vi.restoreAllMocks();
  incoming.headers = new Headers();
});

describe("requestApiClient: what it sends", () => {
  it("sends the person's token and the organisation, uncached", async () => {
    const fetchMock = stubFetch();
    const client = await requestApiClient(config, {
      accessToken: "tok-a",
      organisationId: "org-a",
    });

    await opspictureGetPicture({ client }).unwrap();

    const { url, init, headers } = sent(fetchMock);
    expect(url).toBe("http://auth.test/api/v1/opspicture/org/picture");
    expect(headers.get("authorization")).toBe("Bearer tok-a");
    expect(headers.get("x-barrels-organisation")).toBe("org-a");
    expect(init?.cache).toBe("no-store");
  });

  it("leaves out the token and the organisation when there are none", async () => {
    const fetchMock = stubFetch();
    const client = await requestApiClient(config);

    await opspictureGetPicture({ client }).unwrap();

    const { headers } = sent(fetchMock);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-barrels-organisation")).toBe(false);
  });

  it("uses the app's API prefix", async () => {
    const fetchMock = stubFetch();
    const client = await requestApiClient({
      ...config,
      authApiBaseUrl: "http://auth.test/",
      authApiPrefix: "/api/v2",
    });

    await opspictureGetPicture({ client }).unwrap();

    expect(sent(fetchMock).url).toBe(
      "http://auth.test/api/v2/opspicture/org/picture"
    );
  });

  it("forwards the visitor's address with the shared secret", async () => {
    incoming.headers = new Headers({
      "x-forwarded-for": "203.0.113.7",
      "user-agent": "browser",
    });
    const fetchMock = stubFetch();
    const client = await requestApiClient({
      ...config,
      trustedWebSecret: "test-only-secret",
    });

    await opspictureGetPicture({ client }).unwrap();

    const { headers } = sent(fetchMock);
    expect(headers.get("x-visitor-ip")).toBe("203.0.113.7");
    expect(headers.get("x-visitor-secret")).toBe("test-only-secret");
    expect(headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(headers.get("user-agent")).toBe("browser");
  });

  it("sends the idempotency key", async () => {
    const fetchMock = stubFetch();
    const client = await requestApiClient(config, { idempotencyKey: "key-1" });

    await incidentsCreateNote({
      client,
      path: { incident_id: "inc_1" },
      body: { text: "x" },
    }).unwrap();

    const { headers, init } = sent(fetchMock);
    expect(headers.get("idempotency-key")).toBe("key-1");
    expect(headers.get("content-type")).toBe("application/json");
    expect(init?.body).toBe('{"text":"x"}');
  });

  it("marks a background request, and only then", async () => {
    const fetchMock = stubFetch();

    await opspictureGetPicture({
      client: await requestApiClient(config, { background: true }),
    }).unwrap();
    await opspictureGetPicture({
      client: await requestApiClient(config),
    }).unwrap();

    expect(sent(fetchMock, 0).headers.get("x-background-request")).toBe("1");
    expect(sent(fetchMock, 1).headers.has("x-background-request")).toBe(false);
  });
});

describe("requestApiClient: one request never sees another's session", () => {
  it("keeps two requests at the same time apart", async () => {
    const seen: [string | null, string | null][] = [];
    const { promise: bothSent, resolve: release } =
      Promise.withResolvers<void>();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const headers = new Headers(init?.headers);
      seen.push([
        headers.get("authorization"),
        headers.get("x-barrels-organisation"),
      ]);
      // Neither answers before both are in flight.
      if (seen.length === 2) release();
      await bothSent;
      return json({ for: headers.get("authorization") });
    });
    const call = async (accessToken: string, organisationId: string) =>
      opspictureGetPicture({
        client: await requestApiClient(config, {
          accessToken,
          organisationId,
        }),
      }).unwrap();

    const [first, second] = await Promise.all([
      call("tok-a", "org-a"),
      call("tok-b", "org-b"),
    ]);

    expect(seen.sort()).toEqual([
      ["Bearer tok-a", "org-a"],
      ["Bearer tok-b", "org-b"],
    ]);
    expect(first).toEqual({ for: "Bearer tok-a" });
    expect(second).toEqual({ for: "Bearer tok-b" });
  });

  it("neither writes to the shared client nor reads from it", async () => {
    await requestApiClient(config, { accessToken: "tok-a" });
    expect(JSON.stringify(sharedClient.getConfig())).not.toContain("tok-a");

    configureApiClient({
      getHeaders: () => ({ authorization: "Bearer somebody-else" }),
    });
    const fetchMock = stubFetch();
    await opspictureGetPicture({
      client: await requestApiClient(config),
    }).unwrap();

    expect(sent(fetchMock).headers.has("authorization")).toBe(false);
    configureApiClient({ getHeaders: () => ({}) });
  });
});

describe("requestApiClient: failures", () => {
  it("aborts after the timeout with a plain Error", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          );
        })
    );
    const client = await requestApiClient(config, { timeoutMs: 5 });

    const failure = await opspictureGetPicture({ client })
      .unwrap()
      .catch((error: unknown) => error);

    expect(failure).not.toBeInstanceOf(AuthApiError);
    expect((failure as Error).message).toMatch(TIMED_OUT);
  });

  it("maps a refusal to AuthApiError", async () => {
    stubFetch(() => json({ detail: "Not yours", code: "nope" }, 403));
    const client = await requestApiClient(config);

    const failure = await opspictureGetPicture({ client })
      .unwrap()
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AuthApiError);
    expect(failure).toMatchObject({
      status: 403,
      detail: "Not yours",
      code: "nope",
      body: { detail: "Not yours", code: "nope" },
    });
  });

  it("keeps the status when the refusal's body is cut off", async () => {
    stubFetch(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"detail":'));
            },
            pull(controller) {
              controller.error(new TypeError("terminated"));
            },
          }),
          { status: 401, headers: { "content-type": "application/json" } }
        )
    );
    const client = await requestApiClient(config);

    const failure = await opspictureGetPicture({ client })
      .unwrap()
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AuthApiError);
    expect(failure).toMatchObject({
      status: 401,
      detail: "Auth request failed (401)",
    });
  });

  it("stops when the caller cancels", async () => {
    const fetchMock = stubFetch();
    const client = await requestApiClient(config);
    const caller = new AbortController();

    await opspictureGetPicture({ client, signal: caller.signal }).unwrap();
    const signal = sent(fetchMock).init?.signal;
    expect(signal?.aborted).toBe(false);
    caller.abort();

    expect(signal?.aborted).toBe(true);
  });

  it("leaves the query out of the timeout message", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new DOMException("The operation timed out.", "TimeoutError")
    );
    const client = await requestApiClient(config);

    const failure = await opslogListEntries({
      client,
      path: { log_id: "log_1" },
      query: { q: "a private word" },
    })
      .unwrap()
      .catch((error: unknown) => error);

    expect((failure as Error).message).toBe(
      "Auth API did not respond within 10000ms: http://auth.test/api/v1/opslog/org/logs/log_1/entries"
    );
  });

  it("refuses an answer that the Zod schema refuses", async () => {
    stubFetch(() => json({ wrong: true }));
    const client = await requestApiClient(config);
    const refuses = {
      "~standard": {
        ...anything["~standard"],
        validate: () => ({ issues: [{ message: "wrong shape" }] }),
      },
    };

    await expect(
      opspictureGetPicture({
        client,
        validator: { response: refuses },
      }).unwrap()
    ).rejects.toMatchObject({ name: "ValidationError" });
  });
});
