import type {
  EventIconCatalogue,
  EventIconData,
} from "@barrelsgd/gms/components/event-icon";
import {
  EventIcon,
  EventIconsCredit,
  eventIconFor,
} from "@barrelsgd/gms/components/event-icon";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

const LICENCE = /CC BY 3\.0 IGO/u;
const ADAPTED = /icons adapted from the OCHA/u;

const FLOOD: EventIconData = {
  shapes: [
    { attributes: { d: "M0 0h10v10z" }, tag: "path" },
    { attributes: { cx: "5", cy: "5", r: "2" }, tag: "circle" },
    {
      attributes: { height: "4", rx: "1", width: "6", x: "1", y: "2" },
      tag: "rect",
    },
  ],
  view_box: "0 0 48 48",
};
const ALERT: EventIconData = {
  shapes: [{ attributes: { d: "M1 1" }, tag: "path" }],
  view_box: "0 0 48 41",
};

const CATALOGUE: EventIconCatalogue = {
  credit: "Source: OCHA",
  credit_url: "https://brand.unocha.org/d/xEPytAUjC3sH/icons",
  enabled: true,
  fallback: { event: "", icon: ALERT },
  items: [
    { event: "flash flood warning", icon: FLOOD },
    { event: "lightning", icon: null },
  ],
};

describe("eventIconFor", () => {
  it("finds an event whatever its case or padding", () => {
    expect(eventIconFor(CATALOGUE, "  Flash Flood Warning ")).toBe(FLOOD);
  });

  it("returns nothing for an event whose term has no OCHA icon", () => {
    expect(eventIconFor(CATALOGUE, "Lightning")).toBeNull();
  });

  it("gives free text the fallback icon", () => {
    expect(eventIconFor(CATALOGUE, "Strange local happening")).toBe(ALERT);
  });

  it("returns nothing while the flag is off or the icons did not load", () => {
    expect(eventIconFor(null, "Flash Flood Warning")).toBeNull();
    expect(
      eventIconFor({ ...CATALOGUE, enabled: false }, "Flash Flood Warning")
    ).toBeNull();
  });
});

describe("EventIcon", () => {
  it("draws every shape as a decorative, unfocusable svg", () => {
    const { container } = render(<EventIcon icon={FLOOD} />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
    expect(svg).toHaveAttribute("viewBox", "0 0 48 48");
    expect(svg).toHaveAttribute("fill", "currentColor");
    expect(svg?.querySelector("path")).toHaveAttribute("d", "M0 0h10v10z");
    expect(svg?.querySelector("circle")).toHaveAttribute("r", "2");
    expect(svg?.querySelector("rect")).toHaveAttribute("rx", "1");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("renders nothing without an icon", () => {
    const { container } = render(<EventIcon icon={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("EventIconsCredit", () => {
  it("credits OCHA with a link", () => {
    render(<EventIconsCredit catalogue={CATALOGUE} />);
    expect(screen.getByRole("link", { name: "Source: OCHA" })).toHaveAttribute(
      "href",
      "https://brand.unocha.org/d/xEPytAUjC3sH/icons"
    );
    expect(screen.getByRole("link", { name: LICENCE })).toHaveAttribute(
      "href",
      "https://creativecommons.org/licenses/by/3.0/igo/"
    );
    expect(screen.getByText(ADAPTED)).toBeVisible();
  });

  it("shows no credit when no icons are on", () => {
    const { container } = render(<EventIconsCredit catalogue={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
