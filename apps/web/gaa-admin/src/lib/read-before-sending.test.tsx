import { onlineManager } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { StrictMode, startTransition, useEffect, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PRESS_LASTS_MS, useReadBeforeSending } from "./read-before-sending";

const never = () => Promise.withResolvers<string>().promise;

function setup() {
  const { result, unmount } = renderHook(() => useReadBeforeSending(), {
    wrapper: StrictMode,
  });
  return { readFirst: result.current, unmount };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("gives what was read, and leaves no timer behind", async () => {
  const { readFirst } = setup();
  await expect(readFirst(async () => "read")).resolves.toEqual({
    end: "read",
    value: "read",
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("starts no reading without signal", async () => {
  const { readFirst } = setup();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  onlineManager.setOnline(false);
  const read = vi.fn(never);
  await expect(readFirst(read)).resolves.toEqual({ end: "offline" });
  expect(read).not.toHaveBeenCalled();
});

it("ends when the signal goes, however soon it is back", async () => {
  const { readFirst } = setup();
  const press = readFirst(never);
  onlineManager.setOnline(false);
  onlineManager.setOnline(true);
  await expect(press).resolves.toEqual({ end: "lost" });
  expect(vi.getTimerCount()).toBe(0);
});

it("ends by itself after 15 seconds, and not before", async () => {
  const { readFirst } = setup();
  const ended = vi.fn();
  readFirst(never).then(ended);
  await vi.advanceTimersByTimeAsync(PRESS_LASTS_MS - 1);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(ended).toHaveBeenCalledWith({ end: "late" });
});

it("ends when its component goes, and starts nothing after that", async () => {
  const { readFirst, unmount } = setup();
  const press = readFirst(never);
  act(() => unmount());
  await expect(press).resolves.toEqual({ end: "closed" });
  const read = vi.fn(never);
  await expect(readFirst(read)).resolves.toEqual({ end: "closed" });
  expect(read).not.toHaveBeenCalled();
});

it("is over before the answer that comes while the page goes", async () => {
  // As in a browser: outside act, and left in a transition as the router does.
  vi.useRealTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const held = Promise.withResolvers<string>();
  const press = vi.fn();
  function Page() {
    const readFirst = useReadBeforeSending();
    useEffect(() => {
      // readFirst never rejects: every end is a value.
      void readFirst(() => held.promise).then(press);
    }, [readFirst]);
    // Runs as the page goes, before the clean-up of any useEffect.
    useLayoutEffect(() => () => held.resolve("read"), []);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  root.render(<Page />);
  await vi.waitFor(() => expect(onlineManager.hasListeners()).toBe(true));
  startTransition(() => root.render(null));
  await vi.waitFor(() => expect(press).toHaveBeenCalled());
  expect(press).toHaveBeenCalledWith({ end: "closed" });
});

it("says that a reading failed", async () => {
  const { readFirst } = setup();
  await expect(
    readFirst(() => Promise.reject(new Error("no answer")))
  ).resolves.toEqual({ end: "failed" });
  expect(vi.getTimerCount()).toBe(0);
});

it("stops the reading when the press ends, and not after an answer", async () => {
  const { readFirst } = setup();
  const signals: AbortSignal[] = [];
  const read = (answer: Promise<string>) => (signal: AbortSignal) => {
    signals.push(signal);
    return answer;
  };
  await readFirst(read(Promise.resolve("read")));
  const press = readFirst(read(never()));
  onlineManager.setOnline(false);
  await press;
  expect(signals.map((signal) => signal.aborted)).toEqual([false, true]);
});
