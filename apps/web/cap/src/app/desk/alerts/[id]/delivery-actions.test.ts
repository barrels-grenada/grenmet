import { beforeEach, describe, expect, it, vi } from "vitest";
import { STAFF_ID, staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
const writes = vi.hoisted(() => ({ retryCapDelivery: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/admin-writes", () => writes);
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/auth", () => ({ isAuthApiError: () => false }));

import { retryDelivery } from "./delivery-actions";

const ALERT = "11111111-2222-4333-8444-555555555555";

beforeEach(() => {
  vi.clearAllMocks();
  gate.getDeskGate.mockResolvedValue(staffGate());
  writes.retryCapDelivery.mockResolvedValue({
    attempts: 0,
    key: "push",
    label: "Browser push",
    status: "failed",
  });
});

describe("retryDelivery", () => {
  it("retries a job channel with the staff token", async () => {
    const result = await retryDelivery(ALERT, "push", STAFF_ID);
    expect(result.ok).toBe(true);
    expect(writes.retryCapDelivery).toHaveBeenCalledWith(
      expect.anything(),
      ALERT,
      "push"
    );
  });

  it.each(["social", "map"])("retries the %s picture", async (channel) => {
    expect((await retryDelivery(ALERT, channel, STAFF_ID)).ok).toBe(true);
    expect(writes.retryCapDelivery).toHaveBeenCalledWith(
      expect.anything(),
      ALERT,
      channel
    );
  });

  it("retries the wis2box hand-off like any other job channel", async () => {
    const result = await retryDelivery(ALERT, "wis2box", STAFF_ID);
    expect(result.ok).toBe(true);
    expect(writes.retryCapDelivery).toHaveBeenCalledWith(
      expect.anything(),
      ALERT,
      "wis2box"
    );
  });

  it("refuses without the permission, before calling FastAPI", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate({ deliveryRetry: false }));
    const result = await retryDelivery(ALERT, "push", STAFF_ID);
    expect(result.ok).toBe(false);
    expect(writes.retryCapDelivery).not.toHaveBeenCalled();
  });

  it("refuses a bad id or a channel that is not a job channel", async () => {
    for (const [id, channel] of [
      ["../x", "push"],
      [ALERT, "public_feed"],
      [ALERT, "mqtt"],
      [ALERT, "push/../../x"],
      [ALERT, 5],
    ]) {
      expect((await retryDelivery(id, channel, STAFF_ID)).ok).toBe(false);
    }
    expect(writes.retryCapDelivery).not.toHaveBeenCalled();
  });
});
