import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { JanitorHeader } from "./portal";

describe("JanitorHeader", () => {
  it("puts no list item inside another, which breaks the page on load", () => {
    render(
      <JanitorHeader
        crumbs={[{ href: "/janitor", label: "Janitorial" }]}
        title="Problems"
      />
    );
    const trail = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(
      within(trail).getByRole("link", { name: "Janitorial" })
    ).toHaveAttribute("href", "/janitor");
    expect(trail.querySelector("li li")).toBeNull();
  });
});
