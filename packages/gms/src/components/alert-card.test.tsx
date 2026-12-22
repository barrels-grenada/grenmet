import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AlertCard } from "./alert-card";

const base = {
  hazard: "Heavy rain",
  impact: "Flooding in low-lying areas.",
  response: "Avoid crossing flooded roads.",
  validity: "7:00 AM Mon to 7:00 AM Tue",
} as const;

afterEach(cleanup);

describe("AlertCard", () => {
  it("prints the hazard, impact, response and validity", () => {
    render(<AlertCard {...base} severity="amber" />);
    expect(screen.getByText("Heavy rain")).toBeTruthy();
    expect(screen.getByText("Flooding in low-lying areas.")).toBeTruthy();
    expect(screen.getByText("Avoid crossing flooded roads.")).toBeTruthy();
    expect(screen.getByText("7:00 AM Mon to 7:00 AM Tue")).toBeTruthy();
  });

  it.each([
    ["green", "GREEN WARNING"],
    ["yellow", "YELLOW ADVISORY"],
    ["amber", "AMBER WARNING"],
    ["red", "RED WARNING"],
    ["grey", "EXPIRED"],
  ] as const)("shows %s as %s", (severity, title) => {
    const { container } = render(<AlertCard {...base} severity={severity} />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(container.firstElementChild?.getAttribute("data-severity")).toBe(
      severity
    );
    const strip = screen.getByText(title).closest("div")?.parentElement;
    expect(strip?.className).toContain(`bg-gm-warning-${severity}-bg`);
    expect(strip?.className).toContain(`text-gm-warning-${severity}-fg`);
  });

  it("lets the caller override the strip title", () => {
    render(<AlertCard {...base} severity="red" stripTitle="CUSTOM TITLE" />);
    expect(screen.getByText("CUSTOM TITLE")).toBeTruthy();
    expect(screen.queryByText("RED WARNING")).toBeNull();
  });

  it("marks state and size for styling", () => {
    const { container } = render(
      <AlertCard {...base} severity="grey" size="compact" state="expired" />
    );
    const card = container.firstElementChild;
    expect(card?.getAttribute("data-state")).toBe("expired");
    expect(card?.getAttribute("data-size")).toBe("compact");
  });
});
