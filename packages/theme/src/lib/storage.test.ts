import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDocument } from "../test/media";
import {
  deleteClientCookie,
  getClientCookie,
  setClientCookie,
} from "./cookie.client";
import {
  getLocalStorageValue,
  setLocalStorageValue,
} from "./local-storage.client";
import { persistPreference } from "./preferences-storage";

const setValueToCookie = vi.hoisted(() => vi.fn());
vi.mock("./server-actions", () => ({ setValueToCookie }));

beforeEach(resetDocument);
afterEach(() => {
  vi.restoreAllMocks();
  setValueToCookie.mockReset();
});

describe("client cookie", () => {
  it("reads back what was written", () => {
    setClientCookie("theme_mode", "dark");
    expect(getClientCookie("theme_mode")).toBe("dark");
  });

  it("is undefined for a missing cookie and does not match a longer name", () => {
    setClientCookie("theme_mode_extra", "dark");
    expect(getClientCookie("theme_mode")).toBeUndefined();
  });

  it("deletes a cookie", () => {
    setClientCookie("theme_mode", "dark");
    deleteClientCookie("theme_mode");
    expect(getClientCookie("theme_mode")).toBeUndefined();
  });
});

describe("local storage helpers", () => {
  it("round-trips and returns null when absent", () => {
    expect(getLocalStorageValue("k")).toBeNull();
    setLocalStorageValue("k", "v");
    expect(getLocalStorageValue("k")).toBe("v");
  });

  it("does not throw when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => setLocalStorageValue("k", "v")).not.toThrow();
    expect(getLocalStorageValue("k")).toBeNull();
  });
});

describe("persistPreference", () => {
  it("saves the theme mode in a browser cookie, not on the server", async () => {
    await persistPreference("theme_mode", "dark");
    expect(getClientCookie("theme_mode")).toBe("dark");
    expect(setValueToCookie).not.toHaveBeenCalled();
  });
});
