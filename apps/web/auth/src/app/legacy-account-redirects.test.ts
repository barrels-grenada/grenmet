import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const base = vi.hoisted(() => ({
  url: "https://account.barrels.gd" as string | null,
}));

vi.mock("@/lib/account-links", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/account-links")>()),
  accountPageUrl: (path: string) =>
    base.url === null ? null : new URL(path, base.url).toString(),
}));

import { GET as accessGET } from "./access/route";
import { GET as appsGET } from "./apps/route";
import { GET as organisationRewardsGET } from "./organisations/[organisationId]/rewards/route";
import { GET as venueCodeGET } from "./organisations/[organisationId]/rewards/venues/[venueId]/code/route";
import { GET as acceptGET } from "./organisations/accept/route";
import { GET as joinGET } from "./organisations/join/route";
import { GET as organisationsGET } from "./organisations/route";
import { GET as passwordGET } from "./password/route";
import { GET as rewardsGET } from "./rewards/route";
import { GET as securityGET } from "./security/route";
import { GET as sessionsGET } from "./sessions/route";
import { GET as ticketsGET } from "./tickets/route";

const request = new NextRequest("https://auth.barrels.gd/password");

beforeEach(() => {
  base.url = "https://account.barrels.gd";
});

// Each old auth path answers 308 Permanent Redirect to exactly one account path.
describe("legacy account paths on auth", () => {
  it.each([
    ["/password", passwordGET, "https://account.barrels.gd/security/password"],
    ["/security", securityGET, "https://account.barrels.gd/security"],
    ["/sessions", sessionsGET, "https://account.barrels.gd/security/sessions"],
    ["/access", accessGET, "https://account.barrels.gd/access"],
    ["/apps", appsGET, "https://account.barrels.gd/apps"],
    ["/rewards", rewardsGET, "https://account.barrels.gd/rewards"],
    ["/tickets", ticketsGET, "https://account.barrels.gd/tickets"],
  ])("%s answers 308 to the account app", (_, handler, target) => {
    const response = handler(request);
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(target);
  });

  it.each([
    ["/organisations", () => organisationsGET(request), "/organisations"],
    [
      "/organisations/accept?token=abc_DEF-123456",
      () =>
        acceptGET(
          new NextRequest(
            "https://auth.barrels.gd/organisations/accept?token=abc_DEF-123456"
          )
        ),
      "/organisations/accept?token=abc_DEF-123456",
    ],
    [
      "/organisations/join?app=shopkeeper",
      () =>
        joinGET(
          new NextRequest(
            "https://auth.barrels.gd/organisations/join?app=shopkeeper"
          )
        ),
      "/organisations/join?app=shopkeeper",
    ],
    [
      "/organisations/org_1/rewards",
      () =>
        organisationRewardsGET(request, {
          params: Promise.resolve({ organisationId: "org_1" }),
        }),
      "/organisations/org_1/rewards",
    ],
    [
      "the venue code page",
      () =>
        venueCodeGET(request, {
          params: Promise.resolve({ organisationId: "org_1", venueId: "v-1" }),
        }),
      "/organisations/org_1/rewards/venues/v-1/code",
    ],
  ])("%s answers 308 to the account app", async (_, call, path) => {
    const response = await call();
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      `https://account.barrels.gd${path}`
    );
  });

  it("refuses an organisation or venue id that could change the target path", async () => {
    const bad = ["..", "a/b", "a%2Fb", "a.b", "x".repeat(65), ""];
    for (const id of bad) {
      const rewards = await organisationRewardsGET(request, {
        params: Promise.resolve({ organisationId: id }),
      });
      const code = await venueCodeGET(request, {
        params: Promise.resolve({ organisationId: "org_1", venueId: id }),
      });
      expect(rewards.status).toBe(404);
      expect(code.status).toBe(404);
      expect(rewards.headers.get("location")).toBeNull();
      expect(code.headers.get("location")).toBeNull();
    }
  });

  it("carries the query string over and keeps the host and path fixed", () => {
    const response = passwordGET(
      new NextRequest(
        "https://auth.barrels.gd/password?view=upcoming&next=https://evil.example"
      )
    );
    expect(response.headers.get("location")).toBe(
      "https://account.barrels.gd/security/password?view=upcoming&next=https://evil.example"
    );
  });
});

// Without a known account host a 308 would be cached with a wrong target, so
// the route answers 503 and sends no Location at all.
describe("when the account host is not configured", () => {
  it.each([
    ["/password", passwordGET],
    ["/security", securityGET],
    ["/sessions", sessionsGET],
    ["/access", accessGET],
    ["/apps", appsGET],
    ["/rewards", rewardsGET],
    ["/tickets", ticketsGET],
    ["/organisations", organisationsGET],
    ["/organisations/accept", acceptGET],
    ["/organisations/join", joinGET],
  ])("%s answers 503 with no redirect and no caching", (_, handler) => {
    base.url = null;
    const response = handler(request);
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 503 for an organisation page too", async () => {
    base.url = null;
    const response = await organisationRewardsGET(request, {
      params: Promise.resolve({ organisationId: "org_1" }),
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
  });
});
