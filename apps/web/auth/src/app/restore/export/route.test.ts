import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const { readProof, api } = vi.hoisted(() => ({
  readProof: vi.fn(),
  api: vi.fn(),
}));
vi.mock("@/lib/closed-account-cookie", () => ({ readProof }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  authApiFetchResponse: api,
}));
const closing = {
  email: "ann@example.com",
  restorableUntil: "2027-01-31T02:30:00Z",
};
const origin = "https://auth.example.com";
function post(from = origin) {
  return POST(
    new Request(`${origin}/restore/export`, {
      method: "POST",
      headers: {
        origin: from,
        host: "auth.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...closing, format: "html", proof: "ignored" }),
    })
  );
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
  const result = await post();
  expect(readProof).toHaveBeenCalledWith(closing);
  expect(api).toHaveBeenCalledWith(
    {},
    "/auth/closed-account/export",
    expect.objectContaining({
      body: { proof: "cookie-proof", format: "html" },
      method: "POST",
    })
  );
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(result.headers.get("content-disposition")).toContain("attachment");
  expect(result.headers.get("x-content-type-options")).toBe("nosniff");
  expect(result.headers.has("set-cookie")).toBe(false);
  expect(await result.text()).toBe("page");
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
