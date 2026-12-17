import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  report: vi.fn(),
  revalidate: vi.fn(),
}));

vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("@/lib/staff-gate", () => ({
  requireGate: async () => ({ status: "staff", accessToken: "staff-token" }),
}));
vi.mock("@/lib/access-reviews-api", () => ({
  recordAccessReview: mocks.record,
}));

import { recordAccessReviewAction } from "./actions";

const ID = "3f2b8c1e-9a4d-4e7f-8b2a-1c2d3e4f5a6b";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function apiError(status: number, code?: string): Error {
  return Object.assign(new Error("api"), { status, detail: "x", code });
}

const valid = {
  assignment_id: ID,
  decision: "REVOKE",
  reason: "Left the team",
};

describe("recordAccessReviewAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("records a revoke and redirects with a fixed notice", async () => {
    mocks.record.mockResolvedValue({});
    await expect(recordAccessReviewAction(form(valid))).rejects.toThrow(
      "NEXT_REDIRECT /access-reviews?notice=revoked"
    );
    expect(mocks.record).toHaveBeenCalledWith("staff-token", ID, {
      decision: "REVOKE",
      reason: "Left the team",
    });
  });

  it("records a retain", async () => {
    mocks.record.mockResolvedValue({});
    await expect(
      recordAccessReviewAction(form({ ...valid, decision: "RETAIN" }))
    ).rejects.toThrow("notice=retained");
  });

  it("refuses a short reason or unknown decision before any call", async () => {
    await expect(
      recordAccessReviewAction(form({ ...valid, reason: "no" }))
    ).rejects.toThrow("notice=reason-invalid");
    await expect(
      recordAccessReviewAction(form({ ...valid, decision: "DELETE" }))
    ).rejects.toThrow("notice=failed");
    await expect(
      recordAccessReviewAction(form({ ...valid, assignment_id: "nope" }))
    ).rejects.toThrow("notice=not-found");
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("asks for a step-up on 403 step_up_required", async () => {
    mocks.record.mockRejectedValue(apiError(403, "step_up_required"));
    await expect(recordAccessReviewAction(form(valid))).rejects.toThrow(
      "notice=step-up-required"
    );
  });

  it("maps other refusals to fixed codes and reports server faults", async () => {
    mocks.record.mockRejectedValueOnce(apiError(403));
    await expect(recordAccessReviewAction(form(valid))).rejects.toThrow(
      "notice=review-refused"
    );
    mocks.record.mockRejectedValueOnce(apiError(404));
    await expect(recordAccessReviewAction(form(valid))).rejects.toThrow(
      "notice=not-found"
    );
    mocks.record.mockRejectedValueOnce(apiError(401));
    await expect(recordAccessReviewAction(form(valid))).rejects.toThrow(
      "NEXT_REDIRECT /signin?sign_in=expired"
    );
    mocks.record.mockRejectedValueOnce(apiError(500));
    await expect(recordAccessReviewAction(form(valid))).rejects.toThrow(
      "notice=failed"
    );
    expect(mocks.report).toHaveBeenCalledTimes(1);
  });

  it("rethrows a non-API fault", async () => {
    mocks.record.mockRejectedValue(new Error("network"));
    await expect(recordAccessReviewAction(form(valid))).rejects.toThrow(
      "network"
    );
  });
});
