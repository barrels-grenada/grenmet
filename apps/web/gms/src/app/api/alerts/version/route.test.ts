// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/alerts/version/route";
import type { AlertsResult } from "@/lib/cap-alerts";
import { warningVersion } from "@/lib/cap-alerts";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cap", () => ({ fetchActiveAlerts: read }));

beforeEach(() => read.mockReset());

describe("GET /api/alerts/version", () => {
  it("answers with the version, also when no warning is in effect", async () => {
    const none: AlertsResult = { activeCount: 0, groups: [], status: "ok" };
    read.mockResolvedValue(none);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: warningVersion(none) });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("gives no version while the warnings cannot be read", async () => {
    read.mockResolvedValue({ status: "unavailable" });
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ version: null });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
