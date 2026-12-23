import { expect, it } from "vitest";
import {
  NOT_SENT,
  NotSentError,
  notSentMessage,
  refuseWhenOffline,
} from "./not-sent";

it("refuses only without signal", () => {
  expect(() => refuseWhenOffline(false)).toThrow(NotSentError);
  expect(() => refuseWhenOffline(true)).not.toThrow();
});

it("speaks only for a press that never left", () => {
  expect(notSentMessage(new NotSentError())).toBe(NOT_SENT);
  // A call that left can have arrived: the page keeps its own words.
  expect(notSentMessage(new TypeError("Failed to fetch"))).toBeNull();
  expect(notSentMessage({ status: 409 })).toBeNull();
  expect(notSentMessage(null)).toBeNull();
});
