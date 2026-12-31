import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BusHeader } from "./portal";

describe("BusHeader", () => {
  it("keeps every part of the trail beside the others, never inside one", () => {
    const { container } = render(
      <BusHeader
        crumbs={[
          { href: "/bus", label: "Bus today" },
          { href: "/bus?day=2027-01-12", label: "Tuesday 12 January" },
        ]}
        title="4:10 am, Route 2"
      />
    );
    // A list item inside a list item is not valid HTML: the browser moves it
    // and React throws the server's page away.
    expect(container.querySelectorAll("li li")).toHaveLength(0);
    const trail = screen.getByRole("navigation");
    expect(
      within(trail).getByRole("link", { name: "Bus today" })
    ).toHaveAttribute("href", "/bus");
    expect(trail).toHaveTextContent("4:10 am, Route 2");
  });
});
