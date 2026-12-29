// @vitest-environment node
import { captureException } from "@sentry/nextjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportReadError } from "./report-read-error";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

describe("reportReadError", () => {
  beforeEach(() => {
    vi.mocked(captureException).mockClear();
  });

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

  it("reports each CAP fetch cause once", () => {
    const fetchError = (code: string) =>
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("Could not reach CAP"), { code }),
      });
    const refused = fetchError("ECONNREFUSED");
    const timeout = fetchError("UND_ERR_CONNECT_TIMEOUT");
    for (const error of [
      refused,
      timeout,
      fetchError("ECONNREFUSED"),
      fetchError("UND_ERR_CONNECT_TIMEOUT"),
    ]) {
      reportReadError(error, "cap-public-warnings");
    }
    expect(captureException).toHaveBeenCalledTimes(2);
    const [first, second] = vi.mocked(captureException).mock.calls;
    expect(first?.[0]).toBe(refused);
    expect(second?.[0]).toBe(timeout);
  });
});
