import { render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MoreInSection } from "./more-in-section";
import { PageHeader } from "./page-header";
import { SiteBreadcrumbs } from "./site-breadcrumbs";

vi.mock("next/navigation", () => ({ usePathname: vi.fn() }));

const at = (path: string) => vi.mocked(usePathname).mockReturnValue(path);
const linkNames = () =>
  screen.queryAllByRole("link").map((link) => link.getAttribute("href"));

beforeEach(() => at("/"));

describe("the top of a page", () => {
  it("leads back to the section and group, and leaves the page to its title", () => {
    at("/marine/tides");
    render(
      <>
        <SiteBreadcrumbs />
        <PageHeader title="Tide information" />
      </>
    );
    expect(linkNames()).toEqual([
      "/marine",
      expect.stringContaining("/sitemap#marine"),
    ]);
    expect(screen.getAllByText("Tide information")).toHaveLength(1);
  });

  it("shows no trail on a section's own page", () => {
    at("/marine");
    render(<SiteBreadcrumbs />);
    expect(linkNames()).toEqual([]);
  });
});

describe("the end of a page", () => {
  it("offers other finished pages of the section, its own group first", () => {
    at("/weather/satellite");
    render(<MoreInSection />);
    const links = linkNames();
    expect(screen.getByRole("heading")).toHaveTextContent("More in Weather");
    expect(links[0]).toBe("/weather/conditions");
    expect(links).not.toContain("/weather/satellite");
    expect(links).not.toContain("/weather/radar");
    expect(links).toHaveLength(6);
  });

  it.each(["/marine", "/no-such-page"])("adds nothing on %s", (path) => {
    at(path);
    const { container } = render(<MoreInSection />);
    expect(container).toBeEmptyDOMElement();
  });
});
