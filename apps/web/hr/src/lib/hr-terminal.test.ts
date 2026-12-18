import { AuthApiError } from "@barrelsgd/auth";
import { authApiFetch, authApiFetchResponse } from "@barrelsgd/auth/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportError } from "@/lib/report-error";
import {
  addTerminalUser,
  loadTerminalPunches,
  removeTerminalUser,
  reprocessTerminalPunches,
} from "./hr-terminal";

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({
  authApiFetch: vi.fn(),
  authApiFetchResponse: vi.fn(),
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const USER = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.mocked(authApiFetch).mockReset();
  vi.mocked(authApiFetchResponse).mockReset();
  vi.mocked(reportError).mockReset();
});

describe("terminal reads", () => {
  it("sends the department, outcome and offset the page picked", async () => {
    vi.mocked(authApiFetch).mockResolvedValue({ data: [], count: 0 });
    await loadTerminalPunches("tok", "ops", "UNMAPPED", 50);
    const path = vi.mocked(authApiFetch).mock.calls[0]?.[1];
    expect(path).toContain("department_id=ops");
    expect(path).toContain("outcome=UNMAPPED");
    expect(path).toContain("offset=50");
  });

  it("treats 403 as not granted, unreported", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(new AuthApiError(403, "no"));
    expect(await loadTerminalPunches("tok", "ops", undefined, 0)).toEqual({
      ok: false,
      reason: "not-granted",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a 500 by scope only and never calls it empty", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(new AuthApiError(500, "boom"));
    expect(await loadTerminalPunches("tok", "ops", undefined, 0)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-terminal-punches"
    );
  });
});

describe("terminal writes", () => {
  it("refuses a bad device ID before any call", async () => {
    const outcome = await addTerminalUser("tok", {
      department_id: "ops",
      device_user_id: "has space",
      user_id: USER,
    });
    expect(outcome).toEqual({ ok: false, reason: "invalid" });
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("shows the API's reason for a 409 and does not report it", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(
      new AuthApiError(409, "Device ID already linked")
    );
    const outcome = await addTerminalUser("tok", {
      department_id: "ops",
      device_user_id: "12",
      user_id: USER,
    });
    expect(outcome).toEqual({
      ok: false,
      reason: "refused",
      message: "Device ID already linked",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("removes a link with DELETE and encodes the id", async () => {
    vi.mocked(authApiFetchResponse).mockResolvedValue(new Response(null));
    const outcome = await removeTerminalUser("tok", "a/b");
    expect(outcome.ok).toBe(true);
    const [, path, init] = vi.mocked(authApiFetchResponse).mock.calls[0] ?? [];
    expect(path).toBe("/hr/attendance/terminal-users/a%2Fb");
    expect(init).toMatchObject({ method: "DELETE" });
  });

  it("reports a failed reprocess as unavailable", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(new Error("down"));
    expect(await reprocessTerminalPunches("tok", "ops")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-terminal-reprocess"
    );
  });
});
