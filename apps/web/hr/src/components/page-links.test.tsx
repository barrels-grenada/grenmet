import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PageLinks } from "@/components/page-links";
import { hrefWith } from "@/lib/page-query";

function show(page: number, pages: number) {
  return render(
    <PageLinks
      hrefFor={(next) => hrefWith("/gaa/list", { page: String(next) })}
      label="Pages"
      page={page}
      pages={pages}
    />
  );
}

describe("PageLinks", () => {
  it("links to the page before and after", () => {
    show(2, 3);
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      "/gaa/list?page=1"
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/gaa/list?page=3"
    );
  });

  it("says that a page past the end is empty and links to the last one", () => {
    show(9, 3);
    expect(screen.getByText("There is no page 9.")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to the last page" })
    ).toHaveAttribute("href", "/gaa/list?page=3");
  });

  it("stays away when there is one page or nothing at all", () => {
    expect(show(1, 1).container).toBeEmptyDOMElement();
    expect(show(4, 0).container).toBeEmptyDOMElement();
  });
});
