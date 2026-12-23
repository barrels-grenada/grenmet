import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "./index";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const promotion = { scheduledTime: Date.UTC(2026, 11, 22, 15, 17) };

describe("scheduled", () => {
  it("dispatches promote-staging.yml on main with the token", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await worker.scheduled(promotion, {
      GITHUB_DISPATCH_TOKEN: "dispatch-test-token-01",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://api.github.com/repos/barrels-grenada/grenmet/actions/workflows/promote-staging.yml/dispatches"
    );
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"ref":"main"}');
    expect(init.redirect).toBe("manual");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer dispatch-test-token-01");
    expect(headers.Accept).toBe("application/vnd.github+json");
    expect(headers["User-Agent"]).toBeTruthy();
  });

  it("throws when the token is missing, without calling GitHub", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(worker.scheduled(promotion, {})).rejects.toThrow(
      "GITHUB_DISPATCH_TOKEN"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws on a non-204 response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("no", { status: 403 }))
    );
    await expect(
      worker.scheduled(promotion, {
        GITHUB_DISPATCH_TOKEN: "dispatch-test-token-01",
      })
    ).rejects.toThrow("403");
  });

  it("treats a redirect as a failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 307 }))
    );
    await expect(
      worker.scheduled(promotion, {
        GITHUB_DISPATCH_TOKEN: "dispatch-test-token-01",
      })
    ).rejects.toThrow("307");
  });

  it("has no fetch handler", () => {
    expect("fetch" in worker).toBe(false);
  });
});
