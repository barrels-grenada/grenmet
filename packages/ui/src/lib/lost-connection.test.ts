import { afterEach, describe, expect, it, vi } from "vitest";
import {
  lostConnectionMessage,
  NO_ANSWER,
  NOT_SENT,
  NotSentError,
  refuseWhenOffline,
} from "./lost-connection";

afterEach(() => vi.unstubAllGlobals());

describe("refuseWhenOffline", () => {
  it("refuses only when the browser says that it is offline", () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(refuseWhenOffline).toThrow(NOT_SENT);
    vi.stubGlobal("navigator", { onLine: true });
    expect(refuseWhenOffline).not.toThrow();
    vi.stubGlobal("navigator", {});
    expect(refuseWhenOffline).not.toThrow();
  });
});

describe("lostConnectionMessage", () => {
  it("says nothing was sent only for a press refused before the call", () => {
    expect(lostConnectionMessage(new NotSentError())).toBe(NOT_SENT);
    expect(lostConnectionMessage(new TypeError("Failed to fetch"))).toBe(
      NO_ANSWER
    );
  });

  it("leaves an answer of the server to the page", () => {
    expect(lostConnectionMessage({ status: 409 })).toBeNull();
    expect(lostConnectionMessage(new Error("boom"))).toBeNull();
    expect(lostConnectionMessage(null)).toBeNull();
  });
});
