import { fireEvent, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";
import { renderWithGmsCatalogue as render } from "@/test/with-gms-catalogue";
import { AreaPicker } from "./area-picker";
import { GmsCatalogueProvider } from "./gms-catalogue";

vi.mock("react-map-gl/maplibre", () => ({
  Map: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="cap-map">{children}</div>
  ),
  Source: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Layer: () => null,
  NavigationControl: () => null,
  ScaleControl: () => null,
  AttributionControl: () => null,
}));

describe("AreaPicker", () => {
  it("shows parish choices at full opacity before hydration", () => {
    const html = renderToStaticMarkup(
      <GmsCatalogueProvider catalogue={gmsCatalogueFixture}>
        <AreaPicker onAreasChange={vi.fn()} severity="Unknown" />
      </GmsCatalogueProvider>
    );
    const container = document.createElement("div");
    container.append(document.createRange().createContextualFragment(html));
    const parish = within(container).getByRole("button", {
      name: "St. Andrew",
    });
    // Motion can render a nearly transparent wrapper that still passes toBeVisible.
    for (
      let node: HTMLElement | null = parish;
      node;
      node = node.parentElement
    ) {
      expect(Number(node.style.opacity || 1)).toBe(1);
    }
  });

  it("defaults to the parish (geocode) mode with nothing selected", () => {
    const onAreasChange = vi.fn();
    render(<AreaPicker onAreasChange={onAreasChange} severity="Severe" />);
    expect(screen.getByRole("button", { name: "Parishes" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(onAreasChange).toHaveBeenLastCalledWith([]);
  });

  it("emits a GEOCODE area when a parish is toggled on, and clears it when toggled off", () => {
    const onAreasChange = vi.fn();
    render(<AreaPicker onAreasChange={onAreasChange} severity="Severe" />);

    fireEvent.click(screen.getByRole("button", { name: "St. Andrew" }));
    expect(onAreasChange).toHaveBeenLastCalledWith([
      {
        kind: "GEOCODE",
        area_desc: "Saint Andrew",
        geocodes: [{ value_name: "ISO3166-2:GD", value: "GD-01" }],
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "St. Andrew" }));
    expect(onAreasChange).toHaveBeenLastCalledWith([]);
  });

  it("switches to circle mode and reports no centre until the map is clicked", () => {
    const onAreasChange = vi.fn();
    render(<AreaPicker onAreasChange={onAreasChange} severity="Moderate" />);

    fireEvent.click(screen.getByRole("button", { name: "Circle" }));
    expect(screen.getByText("No centre placed yet.")).toBeInTheDocument();
    expect(onAreasChange).toHaveBeenLastCalledWith([]);
  });

  it("switches to polygon mode and reports the current vertex count", () => {
    render(<AreaPicker onAreasChange={vi.fn()} severity="Minor" />);
    fireEvent.click(screen.getByRole("button", { name: "Polygon" }));
    expect(screen.getByText("0 points")).toBeInTheDocument();
  });

  it("restores a saved draft's parishes and emits them unchanged", () => {
    const onAreasChange = vi.fn();
    const saved = {
      area_desc: "Saint Andrew",
      geocodes: [{ value: "GD-01", value_name: "ISO3166-2:GD" }],
      kind: "GEOCODE" as const,
    };
    render(
      <AreaPicker
        initialAreas={[saved]}
        onAreasChange={onAreasChange}
        severity="Severe"
      />
    );
    expect(screen.getByRole("button", { name: "St. Andrew" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(onAreasChange).toHaveBeenLastCalledWith([saved]);
  });

  it("keeps areas it cannot show exactly as saved until the forecaster redraws", () => {
    const onAreasChange = vi.fn();
    const saved = [
      { area_desc: "Coast", kind: "AREA" as const, polygons: [] },
      { area_desc: "Carriacou", kind: "AREA" as const, polygons: [] },
    ];
    render(
      <AreaPicker
        initialAreas={saved}
        onAreasChange={onAreasChange}
        severity="Severe"
      />
    );
    expect(screen.getByText("Kept as saved (2 areas)")).toBeVisible();
    expect(onAreasChange).toHaveBeenLastCalledWith(saved);

    fireEvent.click(
      screen.getByRole("button", { name: "Draw the areas again" })
    );
    expect(onAreasChange).toHaveBeenLastCalledWith([]);
  });
});
