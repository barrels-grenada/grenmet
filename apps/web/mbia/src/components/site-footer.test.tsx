import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { SiteFooter } from "./site-footer";

it("gives the footer navigation links a 44 px minimum width", () => {
  render(<SiteFooter />);
  const footer = screen.getByRole("navigation", { name: "Footer" });
  for (const link of within(footer).getAllByRole("link")) {
    expect(link).toHaveClass("min-w-11");
  }
});
