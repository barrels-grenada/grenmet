import { beforeEach, describe, expect, it, vi } from "vitest";
import { STAFF_ID, staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
const writes = vi.hoisted(() => ({
  createCapWebhook: vi.fn(),
  updateCapWebhook: vi.fn(),
}));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/admin-writes", () => writes);
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/auth", () => ({ isAuthApiError: () => false }));

import { createWebhook, updateWebhook } from "./actions";

const HOOK = "11111111-2222-4333-8444-555555555555";
const HOOK_RECORD = {
  created_at: "2026-11-29T00:00:00Z",
  id: HOOK,
  name: "Partner",
  status: "INACTIVE",
  updated_at: "2026-11-29T00:00:00Z",
  url: "https://hooks.example.test/cap",
};

beforeEach(() => {
  vi.clearAllMocks();
  gate.getDeskGate.mockResolvedValue(staffGate());
  writes.createCapWebhook.mockResolvedValue({
    ...HOOK_RECORD,
    signing_secret: "secret-once",
  });
  writes.updateCapWebhook.mockResolvedValue(HOOK_RECORD);
});

describe("webhook server actions", () => {
  it("creates a webhook with a valid name and https URL", async () => {
    const body = { name: "Partner", url: "https://hooks.example.test/cap" };
    const result = await createWebhook(body, STAFF_ID);
    expect(result.ok).toBe(true);
    expect(writes.createCapWebhook).toHaveBeenCalledWith("token-test", body);
  });

  it("refuses a create with no name, without calling the API", async () => {
    const result = await createWebhook(
      {
        name: "",
        url: "https://hooks.example.test/cap",
      },
      STAFF_ID
    );
    expect(result.ok).toBe(false);
    expect(writes.createCapWebhook).not.toHaveBeenCalled();
  });

  it("refuses every action when the staff member lacks cap.webhooks.manage", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate({ webhooksManage: false }));
    const created = await createWebhook(
      {
        name: "Partner",
        url: "https://hooks.example.test/cap",
      },
      STAFF_ID
    );
    const changed = await updateWebhook(HOOK, { status: "INACTIVE" }, STAFF_ID);
    expect(created.ok).toBe(false);
    expect(changed.ok).toBe(false);
    expect(writes.createCapWebhook).not.toHaveBeenCalled();
    expect(writes.updateCapWebhook).not.toHaveBeenCalled();
  });

  it("refuses a webhook id that is not a full UUID", async () => {
    for (const bad of [`${HOOK}/..`, "..%2f..", "not-a-uuid"]) {
      const result = await updateWebhook(bad, { status: "INACTIVE" }, STAFF_ID);
      expect(result.ok).toBe(false);
    }
    expect(writes.updateCapWebhook).not.toHaveBeenCalled();
  });

  it("refuses a disable with an unknown status value", async () => {
    const result = await updateWebhook(HOOK, { status: "DISABLED" }, STAFF_ID);
    expect(result.ok).toBe(false);
    expect(writes.updateCapWebhook).not.toHaveBeenCalled();
  });

  it("disables a webhook by status and returns the public record", async () => {
    const result = await updateWebhook(HOOK, { status: "INACTIVE" }, STAFF_ID);
    expect(result.ok).toBe(true);
    expect(writes.updateCapWebhook).toHaveBeenCalledWith("token-test", HOOK, {
      status: "INACTIVE",
    });
  });
});
