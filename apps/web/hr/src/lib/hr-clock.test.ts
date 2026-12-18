import { AuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportError } from "@/lib/report-error";
import { clockAtSite } from "./hr-clock";

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch: vi.fn() }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const KEY = "clock-11111111-1111-4111-8111-111111111111";

function refuse(status: number, detail: string, code?: string) {
  const error = new AuthApiError(status, detail);
  error.code = code;
  vi.mocked(authApiFetch).mockRejectedValue(error);
}

beforeEach(() => {
  vi.mocked(authApiFetch).mockReset();
  vi.mocked(reportError).mockReset();
});

describe("clockAtSite", () => {
  it.each([
    [400, "Invalid attendance", "cannot be recorded for your shift", undefined],
    [403, "Forbidden", "belongs to another department", undefined],
    [404, "Not found", "not valid", undefined],
    [422, "Validation error", "not valid", undefined],
    [
      409,
      "No rostered shift to clock in to at this time",
      "no rostered shift",
      "no_rostered_shift",
    ],
    [
      409,
      "This idempotency key was used at another clock point",
      "already used at another clock point",
      "key_used_at_other_clock_point",
    ],
    [
      409,
      "You clocked at another clock point a moment ago; try again shortly",
      "Wait a few seconds",
      "clocked_elsewhere_recently",
    ],
    [
      409,
      "Clock punch conflict; try again",
      "Reload the page",
      "clock_punch_conflict",
    ],
  ])(
    "maps %i %s to its own wording and never reports it",
    async (status, detail, words, code) => {
      refuse(status, detail, code);
      const outcome = await clockAtSite("tok", "clock-code-1", KEY);
      expect(outcome.ok).toBe(false);
      if (outcome.ok || outcome.reason !== "refused") {
        throw new Error("expected a refusal");
      }
      expect(outcome.message).toContain(words);
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it("keeps the key-reuse and no-shift messages apart", async () => {
    refuse(
      409,
      "No rostered shift to clock in to at this time",
      "no_rostered_shift"
    );
    const noShift = await clockAtSite("tok", "clock-code-1", KEY);
    refuse(
      409,
      "This idempotency key was used at another clock point",
      "key_used_at_other_clock_point"
    );
    const reuse = await clockAtSite("tok", "clock-code-1", KEY);
    expect(noShift).not.toEqual(reuse);
  });

  it("ignores the detail text and falls back to the generic 409 wording", async () => {
    refuse(409, "No rostered shift to clock in to at this time");
    const outcome = await clockAtSite("tok", "clock-code-1", KEY);
    expect(outcome).toMatchObject({ ok: false, reason: "refused" });
    if (outcome.ok || outcome.reason !== "refused") {
      throw new Error("expected a refusal");
    }
    expect(outcome.message).toContain("Reload the page");
  });

  it("reports a 5xx by id only and says unavailable", async () => {
    refuse(500, "boom");
    const outcome = await clockAtSite("tok", "clock-code-1", KEY);
    expect(outcome).toEqual({ ok: false, reason: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(expect.anything(), "hr-clock");
  });

  it("returns the result on success", async () => {
    vi.mocked(authApiFetch).mockResolvedValue({ action: "ARRIVED" });
    const outcome = await clockAtSite("tok", "clock-code-1", KEY);
    expect(outcome).toEqual({ ok: true, result: { action: "ARRIVED" } });
  });
});
