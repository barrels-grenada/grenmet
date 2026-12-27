import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { JourneyLine, JourneySign } from "@/components/journey";
import { JOURNEYS } from "@/lib/journeys";

function goTo(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

afterEach(() => {
  window.location.hash = "";
});

describe("the journey on the first page", () => {
  it("starts with departures", () => {
    render(
      <>
        <JourneySign />
        <JourneyLine />
      </>
    );
    expect(screen.getByRole("link", { name: "Departures" })).toHaveAttribute(
      "aria-current",
      "true"
    );
    expect(
      screen.getByRole("heading", { name: JOURNEYS.departures.title })
    ).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(
      JOURNEYS.departures.steps.length
    );
  });

  it("follows the address to arrivals and back", () => {
    render(
      <>
        <JourneySign />
        <JourneyLine />
      </>
    );
    goTo("#arrivals");
    expect(screen.getByRole("link", { name: "Arrivals" })).toHaveAttribute(
      "aria-current",
      "true"
    );
    expect(
      screen.getByRole("link", { name: "Departures" })
    ).not.toHaveAttribute("aria-current");
    expect(
      screen.getByRole("heading", { name: JOURNEYS.arrivals.title })
    ).toBeInTheDocument();
    goTo("#departures");
    expect(
      screen.getByRole("heading", { name: JOURNEYS.departures.title })
    ).toBeInTheDocument();
  });

  it("keeps both places in the page, so a link to either one lands", () => {
    const { container } = render(<JourneyLine />);
    expect(container.querySelector("#departures")).not.toBeNull();
    expect(container.querySelector("#arrivals")).not.toBeNull();
  });
});
