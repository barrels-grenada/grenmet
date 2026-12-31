import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./env", () => ({
  getEnv: () => ({ CMS_SESSION_COOKIE_NAME: "cms_session" }),
}));

const incoming = vi.hoisted(() => new Headers());
vi.mock("next/headers", () => ({ headers: () => incoming }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
}));
vi.mock("@payload-config", () => ({ default: {} }));
vi.mock("@payloadcms/next/views", () => ({}));
vi.mock("./app/(payload)/admin/importMap", () => ({ importMap: {} }));
vi.mock("payload", () => ({
  getPayload: () => ({ auth: () => ({ user: null }) }),
}));

import Page from "./app/(payload)/admin/[[...segments]]/page";
import { proxy } from "./proxy";

function request(path: string, cookie?: string): NextRequest {
  const headers = new Headers();
  if (cookie) headers.set("cookie", `cms_session=${cookie}`);
  return new NextRequest(`https://cms.barrels.test${path}`, { headers });
}

describe("proxy (signed-out editor visits)", () => {
  it("sends a signed-out visit to /admin on to sign-in before the editor renders", () => {
    const response = proxy(request("/admin"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://cms.barrels.test/auth/start?returnTo=%2Fadmin"
    );
  });

  it("comes back to the page and filter the person asked for", () => {
    const response = proxy(request("/admin/collections/stories?page=2"));
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.searchParams.get("returnTo")).toBe(
      "/admin/collections/stories?page=2"
    );
  });

  it("keeps the editor address and filters when the page finds a stale session", async () => {
    const path = "/admin/collections/stories?page=2&sort=-updatedAt";
    const visit = request(path, "stale");
    visit.headers.set("x-cms-page", "//other.test");
    const response = proxy(visit);
    for (const [key, value] of response.headers) {
      if (key.startsWith("x-middleware-request-")) {
        incoming.set(key.slice("x-middleware-request-".length), value);
      }
    }
    await expect(
      Page({
        params: Promise.resolve({ segments: ["collections", "stories"] }),
        searchParams: Promise.resolve({ page: "2", sort: "-updatedAt" }),
      })
    ).rejects.toThrow(`/signin?${new URLSearchParams({ returnTo: path })}`);
  });

  it("lets a request with a session cookie through to the page's own check", () => {
    const response = proxy(request("/admin", "opaque-session"));
    expect(response.headers.get("location")).toBeNull();
  });
});
