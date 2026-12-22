// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "token" }),
}));

import { handleAction } from "@/lib/action-route";

describe("the redirect after a plain form post", () => {
  it("goes to the public host, not the server's bind address", async () => {
    // In a container the request's URL is the server's bind address.
    const response = await handleAction(
      new Request("https://0.0.0.0:3000/gaa/entries", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          host: "ops.barrels.test",
          origin: "http://ops.barrels.test",
          "x-forwarded-proto": "http",
        },
        body: "text=Runway+swept",
      }),
      Promise.resolve({ org: "gaa" }),
      z.object({ text: z.string() }),
      "entry",
      () => Promise.resolve({ kind: "ok" as const, message: "Saved." })
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.host).toBe("ops.barrels.test");
    expect(location.pathname).toBe("/gaa");
  });
});
