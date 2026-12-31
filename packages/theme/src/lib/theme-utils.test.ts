import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDocument, stubDeviceScheme } from "../test/media";
import {
  applyThemeMode,
  applyThemePreset,
  resolveThemeMode,
  subscribeToSystemTheme,
} from "./theme-utils";

beforeEach(resetDocument);
afterEach(() => vi.unstubAllGlobals());

describe("resolveThemeMode", () => {
  it("follows the device when the mode is system", () => {
    stubDeviceScheme("dark");
    expect(resolveThemeMode("system")).toBe("dark");
    stubDeviceScheme("light");
    expect(resolveThemeMode("system")).toBe("light");
  });

  it("a chosen mode wins over the device", () => {
    stubDeviceScheme("dark");
    expect(resolveThemeMode("light")).toBe("light");
    stubDeviceScheme("light");
    expect(resolveThemeMode("dark")).toBe("dark");
  });

  it("falls back to light for an invalid mode", () => {
    expect(resolveThemeMode("purple" as never)).toBe("light");
  });

  it("falls back to light when the browser cannot report a preference", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(resolveThemeMode("system")).toBe("light");
  });
});

describe("applyThemeMode", () => {
  it("puts the choice on the document", () => {
    const resolved = applyThemeMode("dark");
    const root = document.documentElement;
    expect(resolved).toBe("dark");
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.getAttribute("data-theme-mode")).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
  });

  it("removes the dark class when switching back to light", () => {
    applyThemeMode("dark");
    applyThemeMode("light");
    const root = document.documentElement;
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.style.colorScheme).toBe("light");
  });

  it("keeps the stored word system but applies what the device wants", () => {
    stubDeviceScheme("dark");
    expect(applyThemeMode("system")).toBe("dark");
    const root = document.documentElement;
    expect(root.getAttribute("data-theme-mode")).toBe("system");
    expect(root.classList.contains("dark")).toBe(true);
  });

  it("switches transitions off for the change", () => {
    applyThemeMode("dark");
    expect(
      document.documentElement.classList.contains("disable-transitions")
    ).toBe(true);
  });
});

describe("applyThemePreset", () => {
  it("sets the preset attribute", () => {
    applyThemePreset("soft-pop");
    expect(document.documentElement.getAttribute("data-theme-preset")).toBe(
      "soft-pop"
    );
  });
});

describe("subscribeToSystemTheme", () => {
  it("reports each device change and stops after unsubscribe", () => {
    const device = stubDeviceScheme("light");
    const seen: string[] = [];
    const stop = subscribeToSystemTheme((mode) => seen.push(mode));
    device.set("dark");
    device.set("light");
    stop();
    device.set("dark");
    expect(seen).toEqual(["dark", "light"]);
    expect(device.listenerCount()).toBe(0);
  });

  it("returns a safe no-op when matchMedia is missing", () => {
    vi.stubGlobal("matchMedia", undefined);
    const stop = subscribeToSystemTheme(() => undefined);
    expect(() => stop()).not.toThrow();
  });
});
