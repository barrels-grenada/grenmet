import { AuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadNoticeTargets, sendNotice } from "@/lib/hr-notices";
import { reportError } from "@/lib/report-error";

vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch: vi.fn() }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const NOTICE = { title: "A", message: "B", department_id: "ops" };
const refused = (status: number, body?: unknown) =>
  new AuthApiError(status, "No", [], undefined, body);

beforeEach(() => {
  vi.mocked(authApiFetch).mockReset();
  vi.mocked(reportError).mockReset();
});

describe("hr notices", () => {
  it("treats 403 as not allowed, unreported", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(refused(403));
    await expect(loadNoticeTargets("t", "org")).resolves.toEqual({
      ok: false,
      reason: "not-allowed",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a failed options read", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(refused(500));
    await expect(loadNoticeTargets("t", "org")).resolves.toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });

  it("passes on the wait time of a 429", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(
      refused(429, { retry_after: 90 })
    );
    await expect(sendNotice("t", "org", NOTICE)).resolves.toEqual({
      ok: false,
      reason: "limit",
      retryAfter: 90,
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server error as unconfirmed", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(refused(503));
    await expect(sendNotice("t", "org", NOTICE)).resolves.toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});
