import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JourneyLine, JourneySign } from "@/components/journey";
import { NavLink } from "@/components/nav-link";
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

  it("moves with an entry that the router knows, so Back works later", async () => {
    const pushState = vi.spyOn(window.history, "pushState");
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(
      <>
        <JourneySign />
        <JourneyLine />
      </>
    );
    await userEvent.click(screen.getByRole("link", { name: "Arrivals" }));
    expect(pushState).toHaveBeenCalledExactlyOnceWith(null, "", "/#arrivals");
    expect(scroll).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("heading", { name: JOURNEYS.arrivals.title })
    ).toBeInTheDocument();
    pushState.mockRestore();
  });

  it("goes back to departures with a link to the first page", async () => {
    window.scrollTo = vi.fn();
    render(
      <>
        <NavLink href="/">Home</NavLink>
        <JourneySign />
      </>
    );
    goTo("#arrivals");
    await userEvent.click(screen.getByRole("link", { name: "Home" }));
    expect(screen.getByRole("link", { name: "Departures" })).toHaveAttribute(
      "aria-current",
      "true"
    );
  });
});
