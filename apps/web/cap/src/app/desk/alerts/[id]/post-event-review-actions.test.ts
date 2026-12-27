import { beforeEach, describe, expect, it, vi } from "vitest";
import { STAFF_ID, staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
const writes = vi.hoisted(() => ({ recordCapPostEventReview: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
const auth = vi.hoisted(() => {
  class FakeApiError extends Error {
    status: number;
    detail: string;
    errors: unknown[];
    constructor(status: number, detail: string, errors: unknown[] = []) {
      super(detail);
      this.status = status;
      this.detail = detail;
      this.errors = errors;
    }
  }
  return { FakeApiError };
});
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/admin-writes", () => writes);
vi.mock("@/lib/report-error", () => report);
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) => error instanceof auth.FakeApiError,
}));

import { recordPostEventReview } from "./post-event-review-actions";

const ALERT = "11111111-2222-4333-8444-555555555555";
const BODY = "Rain gauges passed the warning level twice.";

beforeEach(() => {
  vi.clearAllMocks();
  gate.getDeskGate.mockResolvedValue(staffGate());
  writes.recordCapPostEventReview.mockResolvedValue({
    alert_id: ALERT,
    body: BODY,
    created_at: "2026-12-21T18:35:00Z",
    id: "77777777-7777-4777-8777-777777777777",
    recorded_by_user_id: null,
  });
});

describe("recordPostEventReview", () => {
  it("records a valid note with the staff token, the alert id and the body", async () => {
    const result = await recordPostEventReview(ALERT, { body: BODY }, STAFF_ID);
    expect(result.ok).toBe(true);
    expect(writes.recordCapPostEventReview).toHaveBeenCalledWith(
      "token-test",
      ALERT,
      { body: BODY }
    );
  });

  it("accepts a note of exactly 4000 characters", async () => {
    const result = await recordPostEventReview(
      ALERT,
      {
        body: "n".repeat(4000),
      },
      STAFF_ID
    );
    expect(result.ok).toBe(true);
    expect(writes.recordCapPostEventReview).toHaveBeenCalledTimes(1);
  });

  it("refuses without cap.postevent.record, before calling FastAPI, even with cap.dissemination.record", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate({ postEventRecord: false }));
    const result = await recordPostEventReview(ALERT, { body: BODY }, STAFF_ID);
    expect(result.ok).toBe(false);
    expect(writes.recordCapPostEventReview).not.toHaveBeenCalled();
  });

  it("refuses a bad alert id before calling FastAPI", async () => {
    for (const id of ["../x", "not-a-uuid", 5, null]) {
      expect(
        (await recordPostEventReview(id, { body: BODY }, STAFF_ID)).ok
      ).toBe(false);
    }
    expect(writes.recordCapPostEventReview).not.toHaveBeenCalled();
  });

  it("refuses an empty note and a missing body before calling FastAPI", async () => {
    const bad: unknown[] = [{ body: "" }, {}];
    for (const input of bad) {
      expect((await recordPostEventReview(ALERT, input, STAFF_ID)).ok).toBe(
        false
      );
    }
    expect(writes.recordCapPostEventReview).not.toHaveBeenCalled();
  });

  it("shows FastAPI's own text when it refuses a note that is only spaces, under a title about the note", async () => {
    writes.recordCapPostEventReview.mockRejectedValue(
      new auth.FakeApiError(422, "Validation error", [
        {
          loc: ["body", "body"],
          msg: "Write the note first.",
          type: "blank_note",
        },
      ])
    );
    const result = await recordPostEventReview(
      ALERT,
      { body: "   " },
      STAFF_ID
    );
    expect(result).toEqual({
      error: {
        items: ["Write the note first."],
        kind: "validation",
        status: 422,
        title: "The note could not be saved.",
      },
      ok: false,
    });
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("refuses a note of 4001 characters", async () => {
    expect(
      (await recordPostEventReview(ALERT, { body: "n".repeat(4001) }, STAFF_ID))
        .ok
    ).toBe(false);
    expect(writes.recordCapPostEventReview).not.toHaveBeenCalled();
  });

  it("refuses non-object input and a body that is not text", async () => {
    const bad: unknown[] = [null, "a note", 5, ["a note"], { body: 5 }];
    for (const input of bad) {
      expect((await recordPostEventReview(ALERT, input, STAFF_ID)).ok).toBe(
        false
      );
    }
    expect(writes.recordCapPostEventReview).not.toHaveBeenCalled();
  });

  it("returns a FastAPI 409 as a readable error with its status, and does not report it", async () => {
    writes.recordCapPostEventReview.mockRejectedValue(
      new auth.FakeApiError(409, "Warning is not closed")
    );
    const result = await recordPostEventReview(ALERT, { body: BODY }, STAFF_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.status).toBe(409);
    expect(result.error.title).toBeTruthy();
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure and shows a generic error, not the raw cause", async () => {
    const boom = new Error("socket hang up");
    writes.recordCapPostEventReview.mockRejectedValue(boom);
    const result = await recordPostEventReview(ALERT, { body: BODY }, STAFF_ID);
    expect(result.ok).toBe(false);
    expect(report.reportError).toHaveBeenCalledWith(boom, "cap-desk-action");
    if (!result.ok) expect(result.error.title).not.toContain("socket");
  });
});
