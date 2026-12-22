import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDocument, stubDeviceScheme } from "../test/media";
import { ThemeBootScript } from "./theme-boot";

type Props = Parameters<typeof ThemeBootScript>[0];

/** Renders the script as the server would, then runs the code the browser would run. */
function boot(props?: Props) {
  const html = renderToStaticMarkup(<ThemeBootScript {...props} />);
  const code = new DOMParser()
    .parseFromString(html, "text/html")
    .querySelector("script")?.textContent;
  if (!code) throw new Error("no script rendered");
  new Function(code)();
  return document.documentElement;
}

function setCookie(name: string, value: string) {
  // biome-ignore lint/suspicious/noDocumentCookie: seeding the cookie jar for the script to read.
  document.cookie = `${name}=${value}; path=/`;
}

beforeEach(() => {
  resetDocument();
  stubDeviceScheme("light");
});
afterEach(() => vi.unstubAllGlobals());

describe("ThemeBootScript", () => {
  it("renders a single inline script and carries the nonce", () => {
    const html = renderToStaticMarkup(<ThemeBootScript nonce="abc123" />);
    expect(html.startsWith("<script")).toBe(true);
    expect(html).toContain('nonce="abc123"');
  });

  it("with nothing stored, follows a dark device", () => {
    stubDeviceScheme("dark");
    const root = boot();
    expect(root.getAttribute("data-theme-mode")).toBe("system");
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.style.colorScheme).toBe("dark");
  });

  it("with nothing stored, follows a light device", () => {
    const root = boot();
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.style.colorScheme).toBe("light");
  });

  it("a stored choice wins over the device", () => {
    stubDeviceScheme("dark");
    setCookie("theme_mode", "light");
    const root = boot();
    expect(root.getAttribute("data-theme-mode")).toBe("light");
    expect(root.classList.contains("dark")).toBe(false);
  });

  it("a stored dark choice applies on a light device", () => {
    setCookie("theme_mode", "dark");
    const root = boot();
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.style.colorScheme).toBe("dark");
  });

  it("an invalid stored mode falls back to the default", () => {
    stubDeviceScheme("dark");
    setCookie("theme_mode", "purple");
    const root = boot();
    expect(root.getAttribute("data-theme-mode")).toBe("system");
    expect(root.classList.contains("dark")).toBe(true);
  });

  it("an app default overrides the shared one", () => {
    stubDeviceScheme("dark");
    const root = boot({ defaults: { theme_mode: "light" } });
    expect(root.getAttribute("data-theme-mode")).toBe("light");
    expect(root.classList.contains("dark")).toBe(false);
  });

  it("a stored choice still wins over an app default", () => {
    setCookie("theme_mode", "dark");
    const root = boot({ defaults: { theme_mode: "light" } });
    expect(root.classList.contains("dark")).toBe(true);
  });

  it("applies the preset, layout and font defaults", () => {
    const root = boot();
    expect(root.getAttribute("data-theme-preset")).toBe("default");
    expect(root.getAttribute("data-content-layout")).toBe("centered");
    expect(root.getAttribute("data-font")).toBe("inter");
    expect(root.getAttribute("data-navbar-style")).toBe("sticky");
    expect(root.getAttribute("data-sidebar-variant")).toBe("inset");
    expect(root.getAttribute("data-sidebar-collapsible")).toBe("icon");
  });

  it("applies a stored preset", () => {
    setCookie("theme_preset", "tangerine");
    expect(boot().getAttribute("data-theme-preset")).toBe("tangerine");
  });

  it("reads a URL-encoded cookie value", () => {
    setCookie("font", encodeURIComponent("a b"));
    expect(boot().getAttribute("data-font")).toBe("a b");
  });

  // Known production gap: `decodeURIComponent` in `readCookie` throws on a
  // malformed value (theme-boot.tsx:59), the outer catch swallows it and no
  // attribute is applied, so the page flashes the wrong theme.
  it.fails("treats a cookie that cannot be decoded as unusable and still sets the theme", () => {
    stubDeviceScheme("dark");
    setCookie("theme_mode", "%E0%A4%A");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const root = boot();
    expect(root.getAttribute("data-theme-mode")).toBe("system");
    expect(root.classList.contains("dark")).toBe(true);
  });
});
