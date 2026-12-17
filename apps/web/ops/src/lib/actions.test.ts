import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  createIncident: vi.fn(),
  createLogEntry: vi.fn(),
  listIncidentCategories: vi.fn(),
  listLogs: vi.fn(),
  listMyMemberships: vi.fn(),
  openIncident: vi.fn(),
}));

vi.mock("@/lib/api", () => {
  class OpsApiError extends Error {
    readonly status: number;
    constructor(status: number) {
      super(`Request failed (${status})`);
      this.status = status;
    }
  }
  return { ...api, OpsApiError };
});

import { addLogEntry, reportIncident } from "@/lib/actions";
import { OpsApiError } from "@/lib/api";

const membership = {
  status: "active",
  organisation: { id: "org-1", name: "GAA", slug: "gaa" },
};
const log = { id: "log-1", name: "Tower log", archived_at: null };

beforeEach(() => {
  vi.resetAllMocks();
  api.listMyMemberships.mockResolvedValue([membership]);
});

describe("addLogEntry", () => {
  it("writes to the first open log", async () => {
    api.listLogs.mockResolvedValue([
      { ...log, id: "old", archived_at: "2026-01-01T00:00:00Z" },
      log,
    ]);
    api.createLogEntry.mockResolvedValue({});
    const result = await addLogEntry("tok", "gaa", {
      text: "Runway swept",
      location: "RWY 10",
    });
    expect(result.kind).toBe("ok");
    expect(api.createLogEntry).toHaveBeenCalledWith("tok", "org-1", "log-1", {
      text: "Runway swept",
      location: "RWY 10",
    });
  });

  it("says so when there is no open log", async () => {
    api.listLogs.mockResolvedValue([]);
    expect((await addLogEntry("tok", "gaa", { text: "x" })).kind).toBe(
      "no-log"
    );
    expect(api.createLogEntry).not.toHaveBeenCalled();
  });

  it("does not write to a log id the organisation does not have", async () => {
    api.listLogs.mockResolvedValue([log]);
    const result = await addLogEntry("tok", "gaa", {
      text: "x",
      logId: "someone-elses",
    });
    expect(result.kind).toBe("no-log");
  });

  it("treats a slug the person does not belong to as not found", async () => {
    expect((await addLogEntry("tok", "other", { text: "x" })).kind).toBe(
      "not-found"
    );
  });

  it("maps 403 to forbidden and 401 to signed out", async () => {
    api.listLogs.mockRejectedValueOnce(new OpsApiError(403));
    expect((await addLogEntry("tok", "gaa", { text: "x" })).kind).toBe(
      "forbidden"
    );
    api.listLogs.mockRejectedValueOnce(new OpsApiError(401));
    expect((await addLogEntry("tok", "gaa", { text: "x" })).kind).toBe(
      "signed-out"
    );
  });
});

describe("reportIncident", () => {
  const input = { title: "Bird strike", exercise: false };

  it("creates the draft, then opens it", async () => {
    api.createIncident.mockResolvedValue({ id: "i1", reference: "INC-1" });
    api.openIncident.mockResolvedValue({});
    const result = await reportIncident("tok", "gaa", input);
    expect(result).toEqual({ kind: "ok", message: "INC-1 is open." });
    expect(api.openIncident).toHaveBeenCalledWith("tok", "org-1", "i1");
  });

  it("reports a saved draft when opening fails", async () => {
    api.createIncident.mockResolvedValue({ id: "i1", reference: "INC-1" });
    api.openIncident.mockRejectedValue(new OpsApiError(409));
    const result = await reportIncident("tok", "gaa", input);
    expect(result.kind).toBe("partial");
  });

  it("does not open anything when the create is refused", async () => {
    api.createIncident.mockRejectedValue(new OpsApiError(403));
    expect((await reportIncident("tok", "gaa", input)).kind).toBe("forbidden");
    expect(api.openIncident).not.toHaveBeenCalled();
  });
});
