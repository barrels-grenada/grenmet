import { expect, it, vi } from "vitest";

const takeBack = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "tok", userId: "user-a" }),
}));
vi.mock("@/lib/handover", () => ({ takeBack }));

import { POST } from "./route";

const ORIGIN = "https://ops.barrels.gd";

it("withdraws the handover in the path and says so on its page", async () => {
  takeBack.mockResolvedValue({ kind: "ok", message: "Handover withdrawn." });
  const response = await POST(
    new Request(`${ORIGIN}/api/org/gaa/handovers/olh_1/take-back`, {
      body: new URLSearchParams({ writer: "user-a" }),
      headers: { host: "ops.barrels.gd", origin: ORIGIN },
      method: "POST",
    }),
    { params: Promise.resolve({ id: "olh_1", org: "gaa" }) }
  );
  expect(takeBack).toHaveBeenCalledWith("tok", "gaa", "olh_1");
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toContain(
    "/gaa/log/handovers/olh_1"
  );
  expect(response.headers.get("set-cookie")).toContain(
    "ops_flash=ok.handover-withdraw"
  );
});
