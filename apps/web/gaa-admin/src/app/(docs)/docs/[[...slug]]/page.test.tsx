// @vitest-environment jsdom

import { existsSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import DocsPage, { generateStaticParams } from "./page";

// The guide reads the desk address, a server setting that jsdom may not read.
vi.mock("@/lib/env", () => ({ getCapDeskUrl: () => undefined }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
}));

describe("/docs", () => {
  it("sits in the signed-in (docs) group, not the portal frame", () => {
    const dir = path.resolve(import.meta.dirname, "../../");
    expect(existsSync(path.join(dir, "layout.tsx"))).toBe(true);
    expect(existsSync(path.join(import.meta.dirname, "page.tsx"))).toBe(true);
    expect(path.basename(dir)).toBe("(docs)");
  });

  it("renders the index with its document list and the way on", async () => {
    render(await DocsPage({ params: Promise.resolve({}) }));
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Met Office Resource Centre",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: "Read document: Tropical Cyclone Emergency Plan",
      })
    ).toHaveAttribute("href", "/docs/hurricane-plan");
    const pager = screen.getByRole("navigation", {
      name: "Previous and next page",
    });
    expect(pager.querySelector('a[rel="next"]')).toHaveAttribute(
      "href",
      "/docs/hurricane-plan"
    );
    expect(
      screen.getByRole("link", { name: "Before the season" })
    ).toHaveAttribute("href", "/docs/pre-season/general");
  });

  it("renders a moved page with links under /docs", async () => {
    render(
      await DocsPage({ params: Promise.resolve({ slug: ["quickstart"] }) })
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "GMS staff quick start" })
    ).toBeInTheDocument();
  });

  it("opens every former page", async () => {
    for (const params of generateStaticParams()) {
      const { unmount } = render(
        await DocsPage({ params: Promise.resolve(params) })
      );
      expect(screen.getAllByRole("heading").length).toBeGreaterThan(0);
      unmount();
    }
    expect(generateStaticParams()).toHaveLength(40);
  });

  it("answers an unknown page with not-found", async () => {
    await expect(
      DocsPage({ params: Promise.resolve({ slug: ["nope"] }) })
    ).rejects.toThrow("not-found");
  });
});
