import { authGetUserMe } from "@barrelsgd/api-client";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTypingCounts } from "./eregister-activity";

vi.mock("@barrelsgd/api-client", () => ({ authGetUserMe: vi.fn() }));
const asked = vi.mocked(authGetUserMe);
const MINUTE = 60_000;

const answer = (error?: unknown) =>
  ({ data: undefined, error }) as unknown as Awaited<
    ReturnType<typeof authGetUserMe>
  >;

beforeEach(() => {
  vi.useFakeTimers();
  asked.mockReset();
  asked.mockResolvedValue(answer());
});
afterEach(() => {
  vi.useRealTimers();
});

/** One change after `wait`, and the answer to what it asked. */
async function change(typed: () => void, wait = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(wait);
    typed();
    await vi.advanceTimersByTimeAsync(0);
  });
}

it("tells the server of typing at most every five minutes, as activity", async () => {
  const { result } = renderHook(() => useTypingCounts());
  await change(result.current);
  // A key every ten seconds for an hour.
  for (let n = 0; n < 360; n += 1) await change(result.current, 10_000);
  expect(asked).toHaveBeenCalledTimes(13);
  // Not through the client whose requests do not count (#2915).
  for (const [options] of asked.mock.calls) {
    expect(options).toEqual({ throwOnError: false });
  }
});

it("asks nothing while nobody types", async () => {
  const { result } = renderHook(() => useTypingCounts());
  expect(asked).not.toHaveBeenCalled();
  await change(result.current);
  await act(() => vi.advanceTimersByTimeAsync(12 * 60 * MINUTE));
  expect(asked).toHaveBeenCalledTimes(1);
});

it.each([
  ["refused", () => Promise.resolve(answer({ detail: "no" }))],
  ["without an answer", () => Promise.reject(new Error("offline"))],
])("tries again after half a minute when it was %s", async (_, reply) => {
  asked.mockImplementationOnce(reply as unknown as typeof authGetUserMe);
  const { result } = renderHook(() => useTypingCounts());
  await change(result.current);
  await change(result.current, 29_000);
  expect(asked).toHaveBeenCalledTimes(1);
  await change(result.current, 1000);
  expect(asked).toHaveBeenCalledTimes(2);
  await change(result.current, 4 * MINUTE);
  expect(asked).toHaveBeenCalledTimes(2);
});
