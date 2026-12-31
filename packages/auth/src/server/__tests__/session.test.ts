import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthConfig } from "../../types";
import { AuthApiError } from "../../types";

vi.mock("server-only", () => ({}));
const authApiFetch = vi.hoisted(() => vi.fn());
vi.mock("../auth-api-fetch", () => ({
  authApiFetch,
  authApiFormFetch: vi.fn(),
  readSessionCookie: vi.fn(),
}));

import { releaseSession, signOutOfBrowser } from "../session";

const config = {} as AuthConfig;

function sentBodies() {
  return authApiFetch.mock.calls.map(([, , , options]) => options.body);
}

beforeEach(() => {
  authApiFetch.mockReset().mockResolvedValue({ message: "ok" });
});

describe("signOutOfBrowser", () => {
  const press = { session_token: "secret", this_device: true };

  it("ends everything the person opened in this browser", async () => {
    expect(await signOutOfBrowser(config, "secret")).toEqual({ ended: true });
    expect(sentBodies()).toEqual([press]);
  });

  it("tries once more before it says that nobody was signed out", async () => {
    authApiFetch.mockRejectedValueOnce(new Error("no answer"));
    expect(await signOutOfBrowser(config, "secret")).toEqual({ ended: true });
    expect(sentBodies()).toEqual([press, press]);

    const down = new AuthApiError(503, "Down");
    authApiFetch.mockRejectedValue(down);
    expect(await signOutOfBrowser(config, "secret")).toEqual({
      ended: false,
      error: down,
    });
  });

  it("does not make the person wait twice for an API that hangs", async () => {
    vi.useFakeTimers();
    authApiFetch.mockImplementation(() => {
      vi.advanceTimersByTime(10_000);
      return Promise.reject(new Error("timed out"));
    });
    const result = await signOutOfBrowser(config, "secret");
    vi.useRealTimers();
    expect(result.ended).toBe(false);
    expect(authApiFetch).toHaveBeenCalledTimes(1);
  });

  it("counts a cookie that cannot hold a session as ended", async () => {
    authApiFetch.mockRejectedValue(new AuthApiError(422, "No session"));
    expect(await signOutOfBrowser(config, "secret")).toEqual({ ended: true });
  });

  it.each([401, 404])(
    "does not take %i for a sign-out: the API itself never answers that",
    async (status) => {
      authApiFetch.mockRejectedValue(new AuthApiError(status, "No answer"));
      const result = await signOutOfBrowser(config, "secret");
      expect(result.ended).toBe(false);
    }
  );
});

it("an app that lets its session go claims no press on Sign out", async () => {
  await releaseSession(config, "secret");
  expect(sentBodies()).toEqual([{ session_token: "secret" }]);
});
