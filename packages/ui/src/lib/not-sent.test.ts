import { afterEach, expect, it, vi } from "vitest";
import {
  NOT_SENT,
  NotSentError,
  notSentMessage,
  refuseWhenOffline,
} from "./not-sent";

afterEach(() => vi.unstubAllGlobals());

it.each([
  { browser: false, manager: false, refused: true },
  { browser: true, manager: false, refused: false },
  { browser: false, manager: true, refused: false },
  { browser: true, manager: true, refused: false },
])(
  "refuses only when both say offline: %o",
  ({ browser, manager, refused }) => {
    vi.stubGlobal("navigator", { onLine: browser });
    const press = () => refuseWhenOffline(manager);
    if (refused) expect(press).toThrow(NotSentError);
    else expect(press).not.toThrow();
  }
);

it("speaks only for a press that never left", () => {
  expect(notSentMessage(new NotSentError())).toBe(NOT_SENT);
  // A call that left can have arrived: the page keeps its own words.
  expect(notSentMessage(new TypeError("Failed to fetch"))).toBeNull();
  expect(notSentMessage({ status: 409 })).toBeNull();
  expect(notSentMessage(null)).toBeNull();
});
