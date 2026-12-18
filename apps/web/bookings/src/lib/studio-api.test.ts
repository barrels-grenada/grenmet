import { inspect } from "node:util";
import { ResponseError } from "@barrelsgd/api-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiError } from "@/test/studio";
import { actionFailure, studioFailure } from "./studio-errors";

vi.mock("@/env", () => ({
  env: {
    AUTH_API_URL: "http://localhost:8000",
    AUTH_API_V1_STR: "/api/v1",
    AUTH_APP_URL: "http://localhost:3000",
    BOOKINGS_SESSION_COOKIE_NAME: "bookings_session",
    TRUSTED_WEB_SECRET: "fake-secret-fake-secret-fake-secret-0",
    VISITOR_IP_PROXY_HOPS: 1,
  },
}));
vi.mock("next/headers", () => ({
  headers: () =>
    Promise.resolve(new Headers({ "x-forwarded-for": "203.0.113.7" })),
}));

import {
  cancelBooking,
  clearProviderOffer,
  confirmBooking,
  confirmIdentity,
  createMyBusiness,
  declineBooking,
  findOrganisation,
  getAgenda,
  getBooking,
  getBookingByAddress,
  getBusinessProfile,
  getBusinessTimezone,
  getConfirmNeeds,
  listClosures,
  listCustomers,
  listMyOrganisations,
  listProviderOffers,
  listWaitlist,
  markCompleted,
  markNoShow,
  sendConfirmCode,
  setProviderOffer,
} from "./studio-api";

const ORG = "11111111-1111-4111-8111-111111111111";
const BOOKING = "22222222-2222-4222-8222-222222222222";
const PROVIDER = "33333333-3333-4333-8333-333333333333";
const SERVICE = "44444444-4444-4444-8444-444444444444";

interface Seen {
  auth: string | null;
  org: string | null;
  url: string;
}

function stubFetch(status: number, body: unknown) {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: Request | string | URL) => {
      const request = input instanceof Request ? input : new Request(input);
      seen.push({
        auth: request.headers.get("authorization"),
        org: request.headers.get("x-barrels-organisation"),
        url: request.url,
      });
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })
      );
    })
  );
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("studio API reads", () => {
  it("lists organisations with the bearer token and no organisation header", async () => {
    const seen = stubFetch(200, [
      { id: ORG, name: "Sea Salt Spa", slug: "sea-salt-spa", role: "owner" },
    ]);
    const result = await listMyOrganisations("tok-list");
    expect(result).toHaveLength(1);
    expect(seen[0]?.auth).toBe("Bearer tok-list");
    expect(seen[0]?.org).toBeNull();
    expect(seen[0]?.url).toContain("/api/v1/bookings/me/organisations");
  });

  it("finds an organisation only from the person's own list", async () => {
    stubFetch(200, [
      { id: ORG, name: "Sea Salt Spa", slug: "sea-salt-spa", role: "member" },
    ]);
    expect((await findOrganisation("tok-find", "sea-salt-spa"))?.id).toBe(ORG);
    expect(await findOrganisation("tok-find", "someone-else")).toBeNull();
  });

  it("asks for closures that have not ended yet from the business's today", async () => {
    const seen = stubFetch(200, []);
    await listClosures("tok", ORG, 1000, "2026-11-26");
    const url = new URL(seen[0]?.url ?? "");
    expect(url.pathname).toBe("/api/v1/bookings/org/closures");
    expect(url.searchParams.get("ends_on_from")).toBe("2026-11-26");
    expect(url.searchParams.get("size")).toBe("1000");
  });

  it("omits the date filter when no day is given", async () => {
    const seen = stubFetch(200, []);
    await listClosures("tok", ORG, 50);
    const url = new URL(seen[0]?.url ?? "");
    expect(url.searchParams.has("ends_on_from")).toBe(false);
    expect(url.searchParams.get("size")).toBe("50");
  });

  it("sends the bearer token, organisation header and range on the agenda", async () => {
    const seen = stubFetch(200, {
      timezone: "America/Grenada",
      from_date: "2026-10-21",
      to_date: "2026-10-27",
      total: 0,
      limit: 500,
      offset: 0,
      days: [],
    });
    await getAgenda("tok", ORG, {
      fromDate: "2026-10-21",
      toDate: "2026-10-27",
      providerId: BOOKING,
    });
    expect(seen[0]?.auth).toBe("Bearer tok");
    expect(seen[0]?.org).toBe(ORG);
    const url = new URL(seen[0]?.url ?? "");
    expect(url.pathname).toBe("/api/v1/bookings/org/agenda");
    expect(url.searchParams.get("from_date")).toBe("2026-10-21");
    expect(url.searchParams.get("to_date")).toBe("2026-10-27");
    expect(url.searchParams.get("provider_id")).toBe(BOOKING);
  });

  it("asks for one page of customers with the search, as the organisation", async () => {
    const page = { total: 0, limit: 50, offset: 50, customers: [] };
    const seen = stubFetch(200, page);
    expect(
      await listCustomers("tok", ORG, { offset: 50, search: "ada" })
    ).toEqual(page);
    expect(seen[0]?.auth).toBe("Bearer tok");
    expect(seen[0]?.org).toBe(ORG);
    const url = new URL(seen[0]?.url ?? "");
    expect(url.pathname).toBe("/api/v1/bookings/org/customers");
    expect(url.searchParams.get("q")).toBe("ada");
    expect(url.searchParams.get("limit")).toBe("50");
    expect(url.searchParams.get("offset")).toBe("50");
  });

  it("sends the visitor's address with a customers read, for the rate limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: Request | string | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        expect(request.headers.get("x-visitor-ip")).toBe("203.0.113.9");
        expect(request.headers.get("x-visitor-secret")).toBe("hush");
        expect(request.headers.get("authorization")).toBe("Bearer tok");
        return Promise.resolve(
          Response.json({ total: 0, limit: 50, offset: 0, customers: [] })
        );
      })
    );
    await listCustomers("tok", ORG, {
      visitor: { "X-Visitor-IP": "203.0.113.9", "X-Visitor-Secret": "hush" },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("sends the visitor's address when a business signs itself up, for the 3-an-hour limit", async () => {
    let sent: Request | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: Request | string | URL) => {
        sent = input instanceof Request ? input : new Request(input);
        return Promise.resolve(
          Response.json({ slug: "glow" }, { status: 201 })
        );
      })
    );
    await createMyBusiness("tok", "key-1", {
      name: "Glow",
      business_type: "beauty",
    });
    expect(sent?.headers.get("x-visitor-ip")).toBe("203.0.113.7");
    expect(sent?.headers.get("x-visitor-secret")).toBeTruthy();
    expect(sent?.headers.get("authorization")).toBe("Bearer tok");
    expect(sent?.headers.get("idempotency-key")).toBe("key-1");
  });

  it("lists every customer from the start when nothing is searched", async () => {
    const seen = stubFetch(200, {
      total: 0,
      limit: 50,
      offset: 0,
      customers: [],
    });
    await listCustomers("tok", ORG);
    const url = new URL(seen[0]?.url ?? "");
    expect(url.searchParams.has("q")).toBe(false);
    expect(url.searchParams.get("offset")).toBe("0");
  });

  it("drops the search and the token from a failed customers read", async () => {
    stubFetch(500, { detail: "Server fault" });
    const error = await listCustomers("tok-secret", ORG, {
      search: "Ada Lovelace",
      visitor: { "X-Visitor-IP": "203.0.113.9", "X-Visitor-Secret": "hush" },
    }).catch((caught: unknown) => caught);
    expect(ResponseError.is(error)).toBe(true);
    if (!ResponseError.is(error)) {
      return;
    }
    expect(error.status).toBe(500);
    const request = error.request;
    expect(request).toBeInstanceOf(Request);
    if (!(request instanceof Request)) {
      return;
    }
    expect(new URL(request.url).search).toBe("");
    expect(request.headers.get("authorization")).toBeNull();
    const printed = inspect(error, { depth: 6 });
    expect(printed).not.toContain("Lovelace");
    expect(printed).not.toContain("tok-secret");
    expect(printed).not.toContain("hush");
  });

  it("returns null for an unknown booking", async () => {
    const seen = stubFetch(404, { detail: "Not found" });
    expect(await getBooking("tok", ORG, BOOKING)).toBeNull();
    expect(seen[0]?.org).toBe(ORG);
  });

  it("reads the business timezone from its profile", async () => {
    const seen = stubFetch(200, { timezone: "Pacific/Auckland" });
    expect(await getBusinessTimezone("tok", ORG)).toBe("Pacific/Auckland");
    expect(seen[0]?.org).toBe(ORG);
    expect(new URL(seen[0]?.url ?? "").pathname).toBe(
      "/api/v1/bookings/org/profile"
    );
  });

  it("falls back to the default zone when there is no profile yet", async () => {
    stubFetch(404, { detail: "No profile" });
    expect(await getBusinessTimezone("tok", ORG)).toBe("America/Grenada");
  });

  it("returns the public booking address with the profile, not the studio slug", async () => {
    stubFetch(200, {
      currency: "XCD",
      public_slug: "babydoll-beauty-bar",
      timezone: "America/Grenada",
    });
    expect(await getBusinessProfile("tok", ORG)).toEqual({
      currency: "XCD",
      publicSlug: "babydoll-beauty-bar",
      timezone: "America/Grenada",
    });
  });

  it("has no public address when there is no profile yet", async () => {
    stubFetch(404, { detail: "No profile" });
    expect(await getBusinessProfile("tok", ORG)).toEqual({
      currency: "XCD",
      publicSlug: null,
      timezone: "America/Grenada",
    });
  });

  it("rethrows other timezone read failures", async () => {
    stubFetch(500, { detail: "boom" });
    await expect(getBusinessTimezone("tok", ORG)).rejects.toBeInstanceOf(
      ResponseError
    );
  });

  it("lets a server fault reach the caller", async () => {
    stubFetch(500, { detail: "boom" });
    await expect(getBooking("tok", ORG, BOOKING)).rejects.toBeInstanceOf(
      ResponseError
    );
  });
});

describe("studioFailure", () => {
  it.each([
    [401, "signed_out"],
    [403, "forbidden"],
    [404, "not_found"],
    [422, "invalid"],
    [500, "unavailable"],
  ] as const)("maps %s to %s with a next step", (status, kind) => {
    const failure = studioFailure(apiError(status));
    expect(failure.kind).toBe(kind);
    expect(failure.nextStep.length).toBeGreaterThan(0);
  });

  it("rethrows anything that is not an API response", () => {
    expect(() => studioFailure(new TypeError("network"))).toThrow(TypeError);
  });
});

describe("studio errors", () => {
  it("never carry the bearer token when inspected", async () => {
    stubFetch(500, { detail: "boom" });
    const error = await listMyOrganisations("bearer-token-xyz-secret").then(
      () => null,
      (caught: unknown) => caught
    );
    vi.unstubAllGlobals();
    expect(ResponseError.is(error)).toBe(true);
    expect(inspect(error, { depth: 6 })).not.toContain("bearer-token-xyz");
  });
});

describe("studio API actions", () => {
  function stubJson() {
    const calls: {
      body: string;
      method: string;
      org: string | null;
      url: string;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request) => {
        calls.push({
          body: await input.clone().text(),
          method: input.method,
          org: input.headers.get("x-barrels-organisation"),
          url: input.url,
        });
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      })
    );
    return calls;
  }

  it("posts each action to its own route with the organisation header", async () => {
    const calls = stubJson();
    await confirmBooking("tok", ORG, BOOKING);
    await markNoShow("tok", ORG, BOOKING);
    await markCompleted("tok", ORG, BOOKING);
    await declineBooking("tok", ORG, BOOKING, "Full");
    await cancelBooking("tok", ORG, BOOKING, { reason: "Ill" });
    await cancelBooking("tok", ORG, BOOKING, {
      reason: "Ill",
      refundDeposit: false,
    });
    expect(calls.map((call) => call.method)).toEqual([
      "POST",
      "POST",
      "POST",
      "POST",
      "POST",
      "POST",
    ]);
    expect(calls.every((call) => call.org === ORG)).toBe(true);
    expect(calls.every((call) => call.url.includes(BOOKING))).toBe(true);
    expect(calls.map((call) => call.url.split(BOOKING)[1])).toEqual([
      "/confirm",
      "/no-show",
      "/complete",
      "/decline",
      "/cancel",
      "/cancel",
    ]);
    expect(JSON.parse(calls[3]?.body ?? "{}")).toEqual({ reason: "Full" });
    expect(JSON.parse(calls[4]?.body ?? "{}")).toEqual({ reason: "Ill" });
    expect(JSON.parse(calls[5]?.body ?? "{}")).toEqual({
      reason: "Ill",
      refund_deposit: false,
    });
  });

  it("keeps the bearer token out of a failed action", async () => {
    stubFetch(409, {});
    const error = await confirmBooking(
      "bearer-token-act-secret",
      ORG,
      BOOKING
    ).then(
      () => null,
      (caught: unknown) => caught
    );
    expect(actionFailure(error).kind).toBe("conflict");
    expect(inspect(error, { depth: 6 })).not.toContain("bearer-token-act");
  });
});

describe("actionFailure", () => {
  it.each([
    [401, "signed_out"],
    [403, "forbidden"],
    [404, "not_found"],
    [409, "conflict"],
    [422, "invalid"],
    [500, "unavailable"],
  ] as const)("maps %s to %s", (status, kind) => {
    expect(actionFailure(apiError(status)).kind).toBe(kind);
  });

  it("says admin access is needed on a 403", () => {
    expect(actionFailure(apiError(403)).message).toBe(
      "You need admin access to change bookings."
    );
  });

  it("treats a non-API error as unavailable", () => {
    expect(actionFailure(new TypeError("network")).kind).toBe("unavailable");
  });
});

describe("booking by Studio address (#1952)", () => {
  function stubRoutes(search: unknown[]) {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: Request | string | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        urls.push(request.url);
        const body = request.url.includes("/org/bookings/search")
          ? search
          : { id: BOOKING, reference: "SAL-1001" };
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        );
      })
    );
    return urls;
  }

  it("finds a reference with the business's own reference search", async () => {
    const urls = stubRoutes([{ id: BOOKING, reference: "SAL-1001" }]);
    const booking = await getBookingByAddress("tok", ORG, "SAL-1001");
    expect(booking?.id).toBe(BOOKING);
    expect(urls[0]).toContain("/api/v1/bookings/org/bookings/search");
    expect(new URL(urls[0] ?? "").searchParams.get("reference")).toBe(
      "SAL-1001"
    );
    expect(urls[1]).toContain(`/api/v1/bookings/org/bookings/${BOOKING}`);
  });

  it("answers null for a reference the business does not have", async () => {
    const urls = stubRoutes([]);
    expect(await getBookingByAddress("tok", ORG, "SAL-9999")).toBeNull();
    expect(urls).toHaveLength(1);
  });

  it("still opens an older address by id, without a search", async () => {
    const urls = stubRoutes([]);
    const booking = await getBookingByAddress("tok", ORG, BOOKING);
    expect(booking?.id).toBe(BOOKING);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain(`/api/v1/bookings/org/bookings/${BOOKING}`);
  });
});

describe("provider offers API wrappers", () => {
  function stubOffers(body: string) {
    const calls: {
      body: string;
      method: string;
      org: string | null;
      url: string;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request) => {
        calls.push({
          body: await input.clone().text(),
          method: input.method,
          org: input.headers.get("x-barrels-organisation"),
          url: new URL(input.url).pathname,
        });
        return new Response(body === "" ? null : body, {
          status: body === "" ? 204 : 200,
          headers: { "content-type": "application/json" },
        });
      })
    );
    return calls;
  }

  const OFFER_PATH = `/api/v1/bookings/org/providers/${PROVIDER}/services/${SERVICE}/offer`;

  it("lists a provider's offers with a GET on the provider's path", async () => {
    const calls = stubOffers("[]");
    await expect(listProviderOffers("tok", ORG, PROVIDER)).resolves.toEqual([]);
    expect(calls).toEqual([
      {
        body: "",
        method: "GET",
        org: ORG,
        url: `/api/v1/bookings/org/providers/${PROVIDER}/offers`,
      },
    ]);
  });

  it("sets a provider's price and length with a PUT on the service's offer path", async () => {
    const calls = stubOffers("{}");
    await setProviderOffer("tok", ORG, PROVIDER, SERVICE, {
      price_minor: 30_000,
      duration_min: null,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.url).toBe(OFFER_PATH);
    expect(calls[0]?.org).toBe(ORG);
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({
      price_minor: 30_000,
      duration_min: null,
    });
  });

  it("clears a provider's offer with a DELETE on the same path and no body", async () => {
    const calls = stubOffers("");
    await expect(
      clearProviderOffer("tok", ORG, PROVIDER, SERVICE)
    ).resolves.toBeUndefined();
    expect(calls).toEqual([
      { body: "", method: "DELETE", org: ORG, url: OFFER_PATH },
    ]);
  });
  it("reads every page of the waitlist until one is short", async () => {
    const offsets: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: Request | string | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        const offset = Number(new URL(request.url).searchParams.get("offset"));
        offsets.push(offset);
        const size = offset < 1000 ? 500 : 3;
        return Promise.resolve(
          Response.json({
            enabled: true,
            entries: Array.from({ length: size }, (_, i) => ({
              id: `${offset}-${i}`,
            })),
          })
        );
      })
    );
    const page = await listWaitlist("tok", ORG, {
      serviceId: SERVICE,
      wantedOn: "2027-01-05",
    });
    expect(page.entries).toHaveLength(1003);
    expect(page.enabled).toBe(true);
    expect(page.truncated).toBe(false);
    expect(offsets).toEqual([0, 500, 1000]);
  });

  it("says the list is cut short when the safety cap is reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          Response.json({
            enabled: false,
            entries: Array.from({ length: 500 }, (_, i) => ({ id: `${i}` })),
          })
        )
      )
    );
    const page = await listWaitlist("tok", ORG, {
      serviceId: SERVICE,
      wantedOn: "2027-01-05",
    });
    expect(page.truncated).toBe(true);
    expect(page.entries).toHaveLength(10_000);
    expect(fetch).toHaveBeenCalledTimes(20);
  });
});

describe("confirm it's you (#3618)", () => {
  it("reads which proof to ask for, with the Studio token", async () => {
    const seen = stubFetch(200, {
      has_password: false,
      totp_enabled: true,
      email_verified: true,
      google_configured: false,
      google_linked: false,
      sessions: [],
    });
    expect(await getConfirmNeeds("tok")).toEqual({
      hasPassword: false,
      twoStep: true,
    });
    expect(seen[0]?.auth).toBe("Bearer tok");
    expect(seen[0]?.url).toContain("/auth/users/me/security");
  });

  it("sends the code email and the proof", async () => {
    const seen = stubFetch(200, { message: "ok", expires_at: "2026-12-11" });
    await sendConfirmCode("tok");
    await confirmIdentity("tok", { password: "pw", code: "123456" });
    expect(seen[0]?.url).toContain("/auth/users/me/confirm/code");
    expect(seen[1]?.url.endsWith("/auth/users/me/confirm")).toBe(true);
  });

  it("rejects with a redacted error when the API refuses", async () => {
    stubFetch(400, { detail: "no" });
    await expect(confirmIdentity("tok", { password: "pw" })).rejects.toThrow();
    stubFetch(400, { detail: "no" });
    await expect(sendConfirmCode("tok")).rejects.toThrow();
    stubFetch(401, { detail: "no" });
    await expect(getConfirmNeeds("tok")).rejects.toThrow();
  });
});
