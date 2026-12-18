import { describe, expect, it, vi } from "vitest";
import type { FetchMyPhoto } from "./own-profile-image";
import {
  ownProfileImageUrl,
  PHOTO_LOOKUP_TIMEOUT_MS,
} from "./own-profile-image";

const TOKEN = "access-token-test-01";

function lookup(fetchMyPhoto: FetchMyPhoto) {
  const report = vi.fn();
  const result = ownProfileImageUrl("u1", TOKEN, { fetchMyPhoto, report });
  return { result, report };
}

describe("ownProfileImageUrl", () => {
  it("links the photo when the person has one", async () => {
    const fetchMyPhoto = vi
      .fn<FetchMyPhoto>()
      .mockResolvedValue({ user_id: "u1" });
    const { result, report } = lookup(fetchMyPhoto);
    await expect(result).resolves.toBe("/api/v1/profile-images/org/u1?size=64");
    expect(fetchMyPhoto).toHaveBeenCalledWith(
      "/profile-images/me",
      expect.anything(),
      expect.objectContaining({ method: "GET", accessToken: TOKEN })
    );
    expect(fetchMyPhoto.mock.calls[0]?.[2].signal).toBeInstanceOf(AbortSignal);
    expect(report).not.toHaveBeenCalled();
  });

  it("asks for no image and reports nothing when there is no photo (404)", async () => {
    const fetchMyPhoto = vi
      .fn<FetchMyPhoto>()
      .mockRejectedValue(
        Object.assign(new Error("Not found"), { status: 404 })
      );
    const { result, report } = lookup(fetchMyPhoto);
    await expect(result).resolves.toBeUndefined();
    expect(report).not.toHaveBeenCalled();
  });

  it("hides the photo and reports a server error (500)", async () => {
    const error = Object.assign(new Error("Server error"), { status: 500 });
    const { result, report } = lookup(
      vi.fn<FetchMyPhoto>().mockRejectedValue(error)
    );
    await expect(result).resolves.toBeUndefined();
    expect(report).toHaveBeenCalledWith(error, "profile-image");
  });

  it("hides the photo and reports a network failure", async () => {
    const error = new TypeError("fetch failed");
    const { result, report } = lookup(
      vi.fn<FetchMyPhoto>().mockRejectedValue(error)
    );
    await expect(result).resolves.toBeUndefined();
    expect(report).toHaveBeenCalledWith(error, "profile-image");
  });

  it("gives up after the timeout and reports it", async () => {
    vi.useFakeTimers();
    try {
      const fetchMyPhoto = vi.fn<FetchMyPhoto>(
        (_path, _parser, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () =>
              reject(init.signal.reason)
            );
          })
      );
      const { result, report } = lookup(fetchMyPhoto);
      await vi.advanceTimersByTimeAsync(PHOTO_LOOKUP_TIMEOUT_MS + 1);
      await expect(result).resolves.toBeUndefined();
      expect(report).toHaveBeenCalledWith(expect.anything(), "profile-image");
    } finally {
      vi.useRealTimers();
    }
  });
});
