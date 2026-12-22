import { describe, expect, it } from "vitest";
import { PREFERENCE_DEFAULTS } from "./preferences-config";
import { createPreferencesStore } from "./preferences-store";

describe("createPreferencesStore", () => {
  it("starts from the shared defaults", () => {
    const state = createPreferencesStore().getState();
    expect(state.themeMode).toBe(PREFERENCE_DEFAULTS.theme_mode);
    expect(state.themePreset).toBe(PREFERENCE_DEFAULTS.theme_preset);
    expect(state.resolvedThemeMode).toBe("light");
    expect(state.isSynced).toBe(false);
  });

  it("a given starting value wins over the default", () => {
    const state = createPreferencesStore({
      themeMode: "dark",
      font: "serif",
    }).getState();
    expect(state.themeMode).toBe("dark");
    expect(state.font).toBe("serif");
    expect(state.themePreset).toBe("default");
  });

  it("changes the mode and preset through the setters", () => {
    const store = createPreferencesStore();
    store.getState().setThemeMode("dark");
    store.getState().setThemePreset("tangerine");
    store.getState().setResolvedThemeMode("dark");
    expect(store.getState()).toMatchObject({
      themeMode: "dark",
      themePreset: "tangerine",
      resolvedThemeMode: "dark",
    });
  });

  it("tells subscribers when the mode changes", () => {
    const store = createPreferencesStore();
    const modes: string[] = [];
    store.subscribe((s) => modes.push(s.themeMode));
    store.getState().setThemeMode("light");
    expect(modes).toEqual(["light"]);
  });

  it("keeps two stores independent", () => {
    const a = createPreferencesStore();
    const b = createPreferencesStore();
    a.getState().setThemeMode("dark");
    expect(b.getState().themeMode).toBe("system");
  });
});
