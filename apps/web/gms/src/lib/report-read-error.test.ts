// @vitest-environment node
import { captureException } from "@sentry/nextjs";
import { describe, expect, it, vi } from "vitest";
import { reportReadError } from "./report-read-error";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

describe("reportReadError", () => {
  it("reports the same failure once a minute on the server, and another at once", () => {
    vi.useFakeTimers();
    try {
      for (let page = 0; page < 1000; page += 1) {
        reportReadError(new Error("responded 502"), "warnings");
      }
      expect(captureException).toHaveBeenCalledTimes(1);
      reportReadError(new Error("responded 500"), "warnings");
      reportReadError(new Error("responded 502"), "forecast");
      expect(captureException).toHaveBeenCalledTimes(3);
      vi.advanceTimersByTime(60_000);
      reportReadError(new Error("responded 502"), "warnings");
      expect(captureException).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
