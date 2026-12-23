import { onlineManager } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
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

it("passes on the error of a reading that fails", async () => {
  const { readFirst } = setup();
  const failed = new Error("no answer");
  await expect(readFirst(() => Promise.reject(failed))).rejects.toBe(failed);
  expect(vi.getTimerCount()).toBe(0);
});
