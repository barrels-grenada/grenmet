import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { isUnfinishedPath, PUBLIC_NAV_SECTIONS } from "@/lib/nav-sections";
import SitemapPage from "./page";

it("links every section heading to its page and lists no unfinished page", () => {
  render(<SitemapPage />);
  for (const section of PUBLIC_NAV_SECTIONS) {
    const heading = screen.getByRole("heading", {
      level: 2,
      name: section.label,
    });
    expect(within(heading).getByRole("link")).toHaveAttribute(
      "href",
      section.href
    );
  }
  const hrefs = screen
    .getAllByRole("link")
    .map((link) => link.getAttribute("href") ?? "");
  expect(hrefs.filter(isUnfinishedPath)).toEqual([]);
});
