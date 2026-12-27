import { authGetUserMe } from "@barrelsgd/api-client";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTypingCounts } from "./eregister-activity";

const background = vi.hoisted(() => ({ name: "not counted" }));
vi.mock("@barrelsgd/api-client", () => ({ authGetUserMe: vi.fn() }));
vi.mock("./eregister-send", () => ({ backgroundClient: background }));
const asked = vi.mocked(authGetUserMe);
/** The requests that count as activity, and those that do not (#2915). */
const counted = () => asked.mock.calls.filter(([o]) => !o?.client);
const uncounted = () =>
  asked.mock.calls.filter(([o]) => o?.client === (background as unknown));
const MINUTE = 60_000;

const answer = (error?: unknown, id = "me") =>
  ({ data: error ? undefined : { id }, error }) as unknown as Awaited<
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
  const { result } = renderHook(() => useTypingCounts("me"));
  await change(result.current);
  // A key every ten seconds for an hour.
  for (let n = 0; n < 360; n += 1) await change(result.current, 10_000);
  expect(counted()).toHaveLength(13);
  expect(uncounted()).toHaveLength(13);
});

it("asks nothing while nobody types", async () => {
  const { result } = renderHook(() => useTypingCounts("me"));
  expect(asked).not.toHaveBeenCalled();
  await change(result.current);
  await act(() => vi.advanceTimersByTimeAsync(12 * 60 * MINUTE));
  expect(counted()).toHaveLength(1);
});

it.each([
  ["refused", () => Promise.resolve(answer({ detail: "no" }))],
  ["without an answer", () => Promise.reject(new Error("offline"))],
])("tries again after half a minute when it was %s", async (_, reply) => {
  asked.mockImplementationOnce(reply as unknown as typeof authGetUserMe);
  const { result } = renderHook(() => useTypingCounts("me"));
  await change(result.current);
  await change(result.current, 29_000);
  expect(uncounted()).toHaveLength(1);
  expect(counted()).toHaveLength(0);
  await change(result.current, 1000);
  expect(counted()).toHaveLength(1);
  await change(result.current, 4 * MINUTE);
  expect(counted()).toHaveLength(1);
});

it("is no activity of another account that signed in in another tab", async () => {
  asked.mockResolvedValue(answer(undefined, "somebody-else"));
  const { result } = renderHook(() => useTypingCounts("me"));
  await change(result.current);
  await change(result.current, 6 * MINUTE);
  expect(uncounted()).toHaveLength(2);
  expect(counted()).toHaveLength(0);
  // Their own account is signed in again.
  asked.mockResolvedValue(answer());
  await change(result.current, 6 * MINUTE);
  expect(counted()).toHaveLength(1);
});
