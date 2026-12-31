import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDocument, stubDeviceScheme } from "../test/media";
import {
  PreferencesStoreProvider,
  usePreferencesStore,
} from "./preferences-provider";

function Probe() {
  const mode = usePreferencesStore((s) => s.themeMode);
  const resolved = usePreferencesStore((s) => s.resolvedThemeMode);
  const setMode = usePreferencesStore((s) => s.setThemeMode);
  return (
    <div>
      <output data-testid="state">{`${mode}/${resolved}`}</output>
      <button onClick={() => setMode("dark")} type="button">
        dark
      </button>
    </div>
  );
}

const props = {
  themeMode: "system",
  themePreset: "default",
  contentLayout: "centered",
  font: "inter",
  navbarStyle: "sticky",
} as const;

/** The page as the boot script leaves it for a visitor whose mode is system. */
function bootedAsSystem(device: "light" | "dark") {
  document.documentElement.setAttribute("data-theme-mode", "system");
  document.documentElement.classList.toggle("dark", device === "dark");
}

beforeEach(resetDocument);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PreferencesStoreProvider", () => {
  it("applies the device scheme on mount when the mode is system", () => {
    stubDeviceScheme("dark");
    bootedAsSystem("dark");
    render(
      <PreferencesStoreProvider {...props}>
        <Probe />
      </PreferencesStoreProvider>
    );
    expect(screen.getByTestId("state").textContent).toBe("system/dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("follows the device while the mode is system", () => {
    const device = stubDeviceScheme("light");
    bootedAsSystem("light");
    render(
      <PreferencesStoreProvider {...props}>
        <Probe />
      </PreferencesStoreProvider>
    );
    act(() => device.set("dark"));
    expect(screen.getByTestId("state").textContent).toBe("system/dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("a chosen mode is applied to the document and stops following the device", () => {
    const device = stubDeviceScheme("light");
    bootedAsSystem("light");
    render(
      <PreferencesStoreProvider {...props}>
        <Probe />
      </PreferencesStoreProvider>
    );
    act(() => screen.getByText("dark").click());
    expect(screen.getByTestId("state").textContent).toBe("dark/dark");
    expect(document.documentElement.getAttribute("data-theme-mode")).toBe(
      "dark"
    );
    expect(device.listenerCount()).toBe(0);
  });

  it("keeps the mode the boot script already put on the page", () => {
    stubDeviceScheme("light");
    document.documentElement.setAttribute("data-theme-mode", "dark");
    document.documentElement.classList.add("dark");
    render(
      <PreferencesStoreProvider {...props}>
        <Probe />
      </PreferencesStoreProvider>
    );
    expect(screen.getByTestId("state").textContent).toBe("dark/dark");
  });

  it("an invalid mode on the page is ignored", () => {
    stubDeviceScheme("light");
    document.documentElement.setAttribute("data-theme-mode", "purple");
    render(
      <PreferencesStoreProvider {...props}>
        <Probe />
      </PreferencesStoreProvider>
    );
    expect(screen.getByTestId("state").textContent).toBe("light/light");
  });

  it("refuses to be used outside the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow("Missing PreferencesStoreProvider");
  });
});
