import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Checklist } from "@/components/pages/checklist";

afterEach(cleanup);

describe("Checklist", () => {
  it("shows the number of each step", () => {
    render(<Checklist items={["Observe", "Forecast", "Issue"]} ordered />);
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent)
    ).toEqual(["1.Observe", "2.Forecast", "3.Issue"]);
    // The number is read out as well.
    expect(screen.getByText("2.")).not.toHaveAttribute("aria-hidden");
  });

  it("keeps the dot of a kit list out of what is read", () => {
    render(<Checklist items={["Water", "Torch"]} />);
    expect(screen.queryByText("1.")).toBeNull();
    for (const dot of screen.getAllByText("•"))
      expect(dot).toHaveAttribute("aria-hidden", "true");
  });
});
