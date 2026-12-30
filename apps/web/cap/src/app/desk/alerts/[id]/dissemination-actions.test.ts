import { beforeEach, describe, expect, it, vi } from "vitest";
import { STAFF_ID, staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
const writes = vi.hoisted(() => ({ recordCapDissemination: vi.fn() }));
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

import { recordDissemination } from "./dissemination-actions";

const ALERT = "11111111-2222-4333-8444-555555555555";
const WHEN_UTC = "2026-12-21T18:30:00.000Z";

function entry(overrides: Record<string, unknown> = {}) {
  return {
    channel: "phone",
    disseminated_at: WHEN_UTC,
    note: "Confirmed by radio",
    recipient: "Duty officer, airport tower",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  gate.getDeskGate.mockResolvedValue(staffGate());
  writes.recordCapDissemination.mockResolvedValue({
    alert_id: ALERT,
    entries: [],
    reviews: [],
  });
});

describe("recordDissemination", () => {
  it("records a valid entry with the staff token, the alert id and the validated body", async () => {
    const result = await recordDissemination(ALERT, entry(), STAFF_ID);
    expect(result.ok).toBe(true);
    expect(writes.recordCapDissemination).toHaveBeenCalledWith(
      "token-test",
      ALERT,
      {
        channel: "phone",
        disseminated_at: WHEN_UTC,
        note: "Confirmed by radio",
        recipient: "Duty officer, airport tower",
      }
    );
  });

  it("accepts an entry with no recipient and no note, and sends them as null", async () => {
    const result = await recordDissemination(
      ALERT,
      entry({ note: null, recipient: null }),
      STAFF_ID
    );
    expect(result.ok).toBe(true);
    expect(writes.recordCapDissemination).toHaveBeenCalledWith(
      "token-test",
      ALERT,
      expect.objectContaining({ note: null, recipient: null })
    );
  });

  it("refuses without cap.dissemination.record, before calling FastAPI", async () => {
    gate.getDeskGate.mockResolvedValue(
      staffGate({ disseminationRecord: false })
    );
    const result = await recordDissemination(ALERT, entry(), STAFF_ID);
    expect(result.ok).toBe(false);
    expect(writes.recordCapDissemination).not.toHaveBeenCalled();
  });

  it("refuses a bad alert id before calling FastAPI", async () => {
    for (const id of ["../x", "not-a-uuid", 5, null]) {
      expect((await recordDissemination(id, entry(), STAFF_ID)).ok).toBe(false);
    }
    expect(writes.recordCapDissemination).not.toHaveBeenCalled();
  });

  it("refuses an unknown channel, a missing or non-UTC time, and non-object input", async () => {
    const bad: unknown[] = [
      entry({ channel: "fax" }),
      entry({ channel: undefined }),
      entry({ disseminated_at: undefined }),
      entry({ disseminated_at: "" }),
      entry({ disseminated_at: "2026-12-21T14:30:00-04:00" }),
      entry({ disseminated_at: "2026-12-21T14:30" }),
      null,
      "phone",
    ];
    for (const input of bad) {
      expect((await recordDissemination(ALERT, input, STAFF_ID)).ok).toBe(
        false
      );
    }
    expect(writes.recordCapDissemination).not.toHaveBeenCalled();
  });

  // FastAPI owns the two time rules, so the desk repeats its words.
  it("shows FastAPI's own text when it refuses the time, under a title about the entry", async () => {
    for (const text of [
      "That time is in the future. Check the date and time.",
      "That time is before this warning was published (21 Dec 2026, 14:20 Grenada time). Check the date and time.",
    ]) {
      writes.recordCapDissemination.mockRejectedValue(
        new auth.FakeApiError(422, text, [
          { loc: ["body"], msg: text, type: "log_time" },
        ])
      );
      const result = await recordDissemination(ALERT, entry(), STAFF_ID);
      expect(result).toEqual({
        error: {
          items: [text],
          kind: "validation",
          status: 422,
          title: "The entry could not be saved.",
        },
        ok: false,
      });
    }
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("accepts a recipient of 200 characters and a note of 2000, and refuses one character more", async () => {
    expect(
      (
        await recordDissemination(
          ALERT,
          entry({ recipient: "r".repeat(200) }),
          STAFF_ID
        )
      ).ok
    ).toBe(true);
    expect(
      (
        await recordDissemination(
          ALERT,
          entry({ note: "n".repeat(2000) }),
          STAFF_ID
        )
      ).ok
    ).toBe(true);
    expect(writes.recordCapDissemination).toHaveBeenCalledTimes(2);

    vi.clearAllMocks();
    gate.getDeskGate.mockResolvedValue(staffGate());
    expect(
      (
        await recordDissemination(
          ALERT,
          entry({ recipient: "r".repeat(201) }),
          STAFF_ID
        )
      ).ok
    ).toBe(false);
    expect(
      (
        await recordDissemination(
          ALERT,
          entry({ note: "n".repeat(2001) }),
          STAFF_ID
        )
      ).ok
    ).toBe(false);
    expect(writes.recordCapDissemination).not.toHaveBeenCalled();
  });

  it("returns a FastAPI 409 as a readable error with its status, and does not report it", async () => {
    writes.recordCapDissemination.mockRejectedValue(
      new auth.FakeApiError(409, "Already recorded")
    );
    const result = await recordDissemination(ALERT, entry(), STAFF_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.status).toBe(409);
    expect(result.error.title).toBeTruthy();
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure and shows a generic error, not the raw cause", async () => {
    const boom = new Error("socket hang up");
    writes.recordCapDissemination.mockRejectedValue(boom);
    const result = await recordDissemination(ALERT, entry(), STAFF_ID);
    expect(result.ok).toBe(false);
    expect(report.reportError).toHaveBeenCalledWith(boom, "cap-desk-action");
    if (!result.ok) expect(result.error.title).not.toContain("socket");
  });
});
