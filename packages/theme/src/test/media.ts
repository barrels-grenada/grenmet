import { vi } from "vitest";

type Listener = (event: MediaQueryListEvent) => void;

/** A controllable `prefers-color-scheme` stand-in; the device is the boundary jsdom lacks. */
export function stubDeviceScheme(initial: "light" | "dark") {
  let dark = initial === "dark";
  const listeners = new Set<Listener>();
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        get matches() {
          return query.includes("dark") && dark;
        },
        media: query,
        addEventListener: (_: string, l: Listener) => listeners.add(l),
        removeEventListener: (_: string, l: Listener) => listeners.delete(l),
      }) as unknown as MediaQueryList
  );
  return {
    set(next: "light" | "dark") {
      dark = next === "dark";
      for (const l of listeners) {
        l({ matches: dark } as MediaQueryListEvent);
      }
    },
    listenerCount: () => listeners.size,
  };
}

export function resetDocument() {
  const root = document.documentElement;
  for (const name of root.getAttributeNames()) root.removeAttribute(name);
  root.removeAttribute("style");
  for (const cookie of document.cookie.split("; ")) {
    const name = cookie.split("=")[0];
    if (name) {
      // biome-ignore lint/suspicious/noDocumentCookie: test cleanup of the cookie jar.
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/`;
    }
  }
  window.localStorage.clear();
}
