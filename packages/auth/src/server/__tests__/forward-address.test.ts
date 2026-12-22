import { afterEach, describe, expect, it, vi } from "vitest";

// Which address headers `authApiFetch` puts on a call to the API (#4265).

const incoming = vi.hoisted(() => ({ headers: {} as Record<string, string> }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers(incoming.headers)),
  cookies: () =>
    Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

import { authApiFetch } from "../auth-api-fetch";

const SECRET = "test-only-".repeat(4);
const VISITOR = "198.51.100.9";
const CLAIMED = "203.0.113.7";
const EDGE = "192.0.2.1";

const config = {
  appName: "test",
  authApiBaseUrl: "http://auth.test",
  authApiPrefix: "/api/v1",
  authAppUrl: "http://app.test",
  sessionCookieName: "grenmet_session",
};

async function sentHeaders(
  headers: Record<string, string>,
  secret?: string
): Promise<Headers> {
  incoming.headers = headers;
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({}));
  await authApiFetch({ ...config, trustedWebSecret: secret }, "/ping", {
    parse: (value: unknown) => value,
  });
  return new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
}

/**
 * The address the API would record for a Worker's same-zone call, following
 * Cloudflare's documented rules (developers.cloudflare.com/fundamentals/
 * reference/http-headers): CF-Connecting-IP takes the subrequest's x-real-ip
 * (the visitor's own address unless the Worker changes it), and
 * X-Forwarded-For equals it when the Worker sends none. Our proxy then appends
 * the edge address and the API reads the second entry from the right
 * (`connecting_ip` in apps/api/fastapi/src/rate_limit.py). A model, not a
 * recording of Cloudflare.
 */
function addressTheApiReads(sent: Headers): string | undefined {
  const connecting = sent.get("x-real-ip") ?? VISITOR;
  const forwarded = sent.get("x-forwarded-for");
  const chain = forwarded ? `${forwarded}, ${connecting}` : connecting;
  return `${chain}, ${EDGE}`.split(",").at(-2)?.trim();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("address headers from a Cloudflare Worker", () => {
  const asWorker = () =>
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });

  it("never passes on an address the visitor supplied", async () => {
    asWorker();
    const sent = await sentHeaders({
      "cf-connecting-ip": VISITOR,
      "x-forwarded-for": `${CLAIMED}, ${VISITOR}`,
      "x-real-ip": CLAIMED,
    });

    expect(addressTheApiReads(sent)).toBe(VISITOR);
    expect(sent.get("x-real-ip")).toBe(VISITOR);
    expect(sent.get("x-forwarded-for")).toBeNull();
    expect([...sent.values()].join()).not.toContain(CLAIMED);
  });

  it("sends no address when Cloudflare gives none", async () => {
    asWorker();
    const sent = await sentHeaders({
      "cf-connecting-ip": "not-an-address",
      "x-real-ip": CLAIMED,
    });

    expect(sent.get("x-real-ip")).toBeNull();
    expect(sent.get("x-forwarded-for")).toBeNull();
  });

  it.each([
    ["is missing", undefined],
    ["holds more than one value", `${VISITOR}, ${EDGE}`],
  ])("names no visitor when cf-connecting-ip %s", async (_case, connecting) => {
    asWorker();
    const sent = await sentHeaders(
      {
        ...(connecting ? { "cf-connecting-ip": connecting } : {}),
        "x-forwarded-for": CLAIMED,
      },
      SECRET
    );

    expect(sent.get("x-visitor-ip")).toBeNull();
    expect(sent.get("x-visitor-secret")).toBeNull();
    expect(sent.get("x-real-ip")).toBeNull();
  });

  it("without the shared secret, still calls the API with the visitor's own address", async () => {
    asWorker();
    const sent = await sentHeaders({ "cf-connecting-ip": VISITOR });

    expect(sent.get("x-real-ip")).toBe(VISITOR);
    expect(sent.get("x-visitor-ip")).toBeNull();
    expect(sent.get("x-visitor-secret")).toBeNull();
  });

  it("with the shared secret, names the same address as the visitor", async () => {
    asWorker();
    const sent = await sentHeaders(
      { "cf-connecting-ip": VISITOR, "x-forwarded-for": CLAIMED },
      SECRET
    );

    expect(sent.get("x-visitor-ip")).toBe(VISITOR);
    expect(sent.get("x-visitor-secret")).toBe(SECRET);
  });
});

describe("address headers behind our own proxy", () => {
  it("copies x-forwarded-for and x-real-ip as the proxy wrote them", async () => {
    const sent = await sentHeaders(
      {
        "cf-connecting-ip": CLAIMED,
        "x-forwarded-for": `${VISITOR}, ${EDGE}`,
        "x-real-ip": EDGE,
      },
      SECRET
    );

    expect(sent.get("x-forwarded-for")).toBe(`${VISITOR}, ${EDGE}`);
    expect(sent.get("x-real-ip")).toBe(EDGE);
    expect(sent.get("x-visitor-ip")).toBe(EDGE);
  });

  it("adds no address header the request did not carry", async () => {
    const sent = await sentHeaders({ "cf-connecting-ip": CLAIMED });

    expect(sent.get("x-real-ip")).toBeNull();
    expect(sent.get("x-forwarded-for")).toBeNull();
  });
});
