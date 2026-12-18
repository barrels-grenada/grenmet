import { AuthApiError } from "@barrelsgd/auth";
import { authApiFetch, authApiFetchResponse } from "@barrelsgd/auth/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportError } from "@/lib/report-error";
import {
  createNotificationSnooze,
  endNotificationSnooze,
  loadNotificationSnoozes,
} from "./hr-setup-snoozes";

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({
  authApiFetch: vi.fn(),
  authApiFetchResponse: vi.fn(),
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const ID = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.mocked(authApiFetch).mockReset();
  vi.mocked(authApiFetchResponse).mockReset();
  vi.mocked(reportError).mockReset();
});

describe("loadNotificationSnoozes", () => {
  it("reads the organisation's snoozes", async () => {
    vi.mocked(authApiFetch).mockResolvedValue([]);
    expect(await loadNotificationSnoozes("tok", "org-1")).toEqual({
      ok: true,
      snoozes: [],
    });
    expect(vi.mocked(authApiFetch).mock.calls[0]?.[1]).toBe(
      "/notifications/snoozes?organisation_id=org-1"
    );
  });

  it("treats 403 as not an administrator, unreported", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(new AuthApiError(403, "no"));
    expect(await loadNotificationSnoozes("tok", "org-1")).toEqual({
      ok: false,
      reason: "not-admin",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a 500 by scope and never calls it empty", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(new AuthApiError(500, "boom"));
    expect(await loadNotificationSnoozes("tok", "org-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-setup-snoozes"
    );
  });
});

describe("snooze writes", () => {
  it("posts the snooze with the organisation in the query", async () => {
    vi.mocked(authApiFetch).mockResolvedValue({ id: ID });
    const until = new Date("2026-12-18T10:00:00Z");
    await createNotificationSnooze("tok", "org-1", {
      eventKey: "leave.pending",
      until,
      reason: "",
      entityType: null,
      entityId: null,
    });
    const [, path, , init] = vi.mocked(authApiFetch).mock.calls[0] ?? [];
    expect(path).toBe("/notifications/snoozes?organisation_id=org-1");
    expect(init).toMatchObject({
      method: "POST",
      body: { event_key: "leave.pending", until: until.toISOString() },
    });
  });

  it("does not send an over-long reason", async () => {
    const outcome = await createNotificationSnooze("tok", "org-1", {
      eventKey: "leave.pending",
      until: new Date(),
      reason: "x".repeat(301),
      entityType: null,
      entityId: null,
    });
    expect(outcome).toEqual({ ok: false, reason: "invalid" });
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("deletes by id within the organisation", async () => {
    vi.mocked(authApiFetchResponse).mockResolvedValue(new Response(null));
    expect(await endNotificationSnooze("tok", "org-1", ID)).toEqual({
      ok: true,
      value: true,
    });
    const [, path, init] = vi.mocked(authApiFetchResponse).mock.calls[0] ?? [];
    expect(path).toBe(`/notifications/snoozes/${ID}?organisation_id=org-1`);
    expect(init).toMatchObject({ method: "DELETE" });
  });

  it("reports an unexpected failure by scope only", async () => {
    vi.mocked(authApiFetchResponse).mockRejectedValue(
      new AuthApiError(500, "boom")
    );
    expect(await endNotificationSnooze("tok", "org-1", ID)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-setup-snooze-end"
    );
  });
});
