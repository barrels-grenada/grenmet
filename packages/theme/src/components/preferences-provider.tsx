"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { StoreApi } from "zustand";
import { useStore } from "zustand";

import {
  CONTENT_LAYOUT_VALUES,
  NAVBAR_STYLE_VALUES,
  SIDEBAR_COLLAPSIBLE_VALUES,
  SIDEBAR_VARIANT_VALUES,
} from "../lib/layout";
import type { PreferencesState } from "../lib/preferences-store";
import { createPreferencesStore } from "../lib/preferences-store";
import { THEME_MODE_VALUES, THEME_PRESET_VALUES } from "../lib/theme";
import { applyThemeMode, subscribeToSystemTheme } from "../lib/theme-utils";

const PreferencesStoreContext =
  createContext<StoreApi<PreferencesState> | null>(null);

function getSafeValue<T extends string>(
  raw: string | null,
  allowed: readonly T[]
): T | undefined {
  if (!raw) return;
  return allowed.includes(raw as T) ? (raw as T) : undefined;
}

function readDomState(): Partial<PreferencesState> {
  const root = document.documentElement;

  const themeModeAttr = getSafeValue(
    root.getAttribute("data-theme-mode"),
    THEME_MODE_VALUES
  );
  const resolvedMode = root.classList.contains("dark") ? "dark" : "light";

  return {
    themeMode: themeModeAttr ?? resolvedMode,
    resolvedThemeMode: resolvedMode,
    themePreset: getSafeValue(
      root.getAttribute("data-theme-preset"),
      THEME_PRESET_VALUES
    ),
    // Font keys are owned by the app's registry, so accept the raw attribute.
    font: root.getAttribute("data-font") ?? undefined,
    contentLayout: getSafeValue(
      root.getAttribute("data-content-layout"),
      CONTENT_LAYOUT_VALUES
    ),
    navbarStyle: getSafeValue(
      root.getAttribute("data-navbar-style"),
      NAVBAR_STYLE_VALUES
    ),
    sidebarVariant: getSafeValue(
      root.getAttribute("data-sidebar-variant"),
      SIDEBAR_VARIANT_VALUES
    ),
    sidebarCollapsible: getSafeValue(
      root.getAttribute("data-sidebar-collapsible"),
      SIDEBAR_COLLAPSIBLE_VALUES
    ),
  };
}

export const PreferencesStoreProvider = ({
  children,
  themeMode,
  themePreset,
  contentLayout,
  font,
  navbarStyle,
}: {
  children: React.ReactNode;
  themeMode: PreferencesState["themeMode"];
  themePreset: PreferencesState["themePreset"];
  contentLayout: PreferencesState["contentLayout"];
  font: PreferencesState["font"];
  navbarStyle: PreferencesState["navbarStyle"];
}) => {
  const [store] = useState<StoreApi<PreferencesState>>(() =>
    createPreferencesStore({
      themeMode,
      themePreset,
      contentLayout,
      font,
      navbarStyle,
    })
  );

  const domSnapshotRef = useRef<Partial<PreferencesState> | null>(null);

  useEffect(() => {
    const domState = readDomState();
    domSnapshotRef.current = domState;

    store.setState((prev) => ({
      ...prev,
      ...domState,
      isSynced: true,
    }));
  }, [store]);

  useEffect(() => {
    let unsubscribeMedia: (() => void) | undefined;

    const applyFromMode = (mode: PreferencesState["themeMode"]) => {
      unsubscribeMedia?.();
      const resolved = applyThemeMode(mode);
      store.setState((prev) => ({ ...prev, resolvedThemeMode: resolved }));

      if (mode === "system") {
        unsubscribeMedia = subscribeToSystemTheme(() => {
          const next = applyThemeMode("system");
          store.setState((prev) => ({ ...prev, resolvedThemeMode: next }));
        });
      }
    };

    const startMode =
      domSnapshotRef.current?.themeMode ?? store.getState().themeMode;
    applyFromMode(startMode);

    const unsubscribeStore = store.subscribe((s, p) => {
      if (s.themeMode !== p.themeMode) applyFromMode(s.themeMode);
    });

    return () => {
      unsubscribeMedia?.();
      unsubscribeStore();
    };
  }, [store]);

  return (
    <PreferencesStoreContext.Provider value={store}>
      {children}
    </PreferencesStoreContext.Provider>
  );
};

export const usePreferencesStore = <T,>(
  selector: (state: PreferencesState) => T
): T => {
  const store = useContext(PreferencesStoreContext);
  if (!store) throw new Error("Missing PreferencesStoreProvider");
  return useStore(store, selector);
};
