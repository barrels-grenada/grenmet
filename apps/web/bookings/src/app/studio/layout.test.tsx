import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { preferencesMock } from "@/test/admin-shell";

vi.mock("@barrelsgd/theme/components/preferences-provider", () =>
  preferencesMock()
);

// The request's policy, as src/proxy.ts forwards it (#2348).
const requestHeaders = vi.hoisted(() => ({ policy: "" }));
vi.mock("next/headers", () => ({
  headers: () =>
    Promise.resolve(
      new Headers(
        requestHeaders.policy
          ? { "content-security-policy-report-only": requestHeaders.policy }
          : {}
      )
    ),
}));

import StudioLayout, { metadata, viewport } from "./layout";

describe("studio layout", () => {
  it("passes the page through: each area draws its own frame", async () => {
    render(await StudioLayout({ children: <p>Page</p> }));
    expect(screen.getByText("Page")).toBeInTheDocument();
  });

  it("boots the studio light, with the sticky top bar", async () => {
    render(await StudioLayout({ children: <p>Page</p> }));
    const script = document.querySelector("script");
    expect(script?.innerHTML).toContain('"theme_mode":"light"');
    expect(script?.innerHTML).toContain('"navbar_style":"sticky"');
  });

  it("puts the request's CSP nonce on the inline boot script", async () => {
    requestHeaders.policy = "script-src 'self' 'nonce-bjE=' 'strict-dynamic'";
    try {
      const { container } = render(
        await StudioLayout({ children: <p>Page</p> })
      );
      expect(container.querySelector("script")?.getAttribute("nonce")).toBe(
        "bjE="
      );
    } finally {
      requestHeaders.policy = "";
    }
  });

  it("is never indexed and links the install manifest and theme colour", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.manifest).toBe("/studio-manifest.webmanifest");
    expect(viewport.themeColor).toBe("#15006b");
  });
});
