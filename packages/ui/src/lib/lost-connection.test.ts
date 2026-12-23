import { describe, expect, it } from "vitest";
import {
  lostConnectionMessage,
  NO_ANSWER,
  NOT_SENT,
  NotSentError,
  refuseWhenOffline,
} from "./lost-connection";

describe("refuseWhenOffline", () => {
  it("refuses only without signal", () => {
    expect(() => refuseWhenOffline(false)).toThrow(NOT_SENT);
    expect(() => refuseWhenOffline(true)).not.toThrow();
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
