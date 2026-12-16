import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "@/proxy";

function request(path: string, cookie?: string) {
  return new NextRequest(`http://localhost:3044${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

describe("proxy", () => {
  it("sends a signed-out visitor to sign-in with the page to return to", () => {
    const response = proxy(request("/gaa"));
    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe("/gaa");
  });

  it("answers 401 to a signed-out poll instead of redirecting it", () => {
    expect(proxy(request("/api/picture/gaa")).status).toBe(401);
  });

  it("lets the health check and a signed-in visitor through", () => {
    expect(proxy(request("/api/health")).headers.get("location")).toBeNull();
    const signedIn = proxy(request("/gaa", "ops_session=abc"));
    expect(signedIn.headers.get("location")).toBeNull();
  });
});
