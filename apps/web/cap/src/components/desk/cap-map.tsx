"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import type { ReactNode } from "react";
import { useMemo } from "react";
import type {
  LayerProps,
  MapLayerMouseEvent,
  MapRef,
} from "react-map-gl/maplibre";
import {
  AttributionControl,
  Layer,
  Map as MapLibreMap,
  NavigationControl,
  ScaleControl,
  Source,
} from "react-map-gl/maplibre";
import { GRENADA_PARISH_BOUNDARIES } from "@/data/grenada-boundaries";
import { buildParishFillPaint } from "@/lib/desk/cap/parish-fill-paint";
import { MAPLIBRE_WORKER_URL } from "@/lib/maplibre-worker";

/** Grenada + Carriacou/Petite Martinique, with a little sea margin. */
export const GRENADA_BOUNDS: [[number, number], [number, number]] = [
  [-61.85, 11.95],
  [-61.35, 12.58],
];

export const PARISH_FILL_LAYER_ID = "cap-parish-fill";
export const PARISH_LINE_LAYER_ID = "cap-parish-line";

// Land must stand clearly off the sea: a darker sand fill on the light sea,
// with an outline that reads as a boundary rather than a faint seam. The cap
// app has no dark theme (nothing sets a .dark class), so there is no dark map.
const LAND_LIGHT = "#d9cdaf";
const LAND_LINE_LIGHT = "#6f5f3a";
const SEA_LIGHT = "#e7f3fb";

/**
 * No basemap tile source: maplibre-gl and react-map-gl are already
 * dependencies here, but no pmtiles/vector-tile hosting exists yet (see the
 * CAP editor redesign notes). Rendering only the bundled Grenada parish
 * GeoJSON as WebGL vector layers keeps this fully self-contained — it works
 * offline and never depends on a third-party tile CDN being up, which
 * matters for a hazard-warning tool.
 */
function useBlankOceanStyle() {
  return useMemo(
    () => ({
      version: 8 as const,
      sources: {},
      layers: [
        {
          id: "cap-ocean-bg",
          type: "background" as const,
          paint: { "background-color": SEA_LIGHT },
        },
      ],
    }),
    []
  );
}

export interface CapMapProps {
  children?: ReactNode;
  cursor?: string;
  height?: number | string;
  interactiveLayerIds?: string[];
  mapRef?: React.Ref<MapRef>;
  onClick?: (event: MapLayerMouseEvent) => void;
  onMouseMove?: (event: MapLayerMouseEvent) => void;
  /** Parishes to paint in `selectedColour`; everything else keeps the flat land tone. */
  parishHighlight?: { ids: readonly string[]; colour: string };
}

export function CapMap({
  children,
  cursor,
  height = 340,
  parishHighlight,
  interactiveLayerIds,
  mapRef,
  onClick,
  onMouseMove,
}: CapMapProps) {
  const mapStyle = useBlankOceanStyle();

  return (
    <MapLibreMap
      attributionControl={false}
      cursor={cursor}
      initialViewState={{
        bounds: GRENADA_BOUNDS,
        fitBoundsOptions: { padding: 20 },
      }}
      interactiveLayerIds={interactiveLayerIds ?? [PARISH_FILL_LAYER_ID]}
      mapStyle={mapStyle}
      onClick={onClick}
      onMouseMove={onMouseMove}
      ref={mapRef}
      style={{ height, width: "100%" }}
      workerUrl={MAPLIBRE_WORKER_URL}
    >
      <NavigationControl
        position="top-right"
        showCompass
        visualizePitch={false}
      />
      <ScaleControl position="bottom-left" unit="metric" />
      <AttributionControl
        compact
        customAttribution="Boundaries: geoBoundaries, © OpenStreetMap contributors"
        position="bottom-right"
      />
      <Source data={GRENADA_PARISH_BOUNDARIES} id="cap-parishes" type="geojson">
        <Layer
          id={PARISH_FILL_LAYER_ID}
          paint={
            {
              "fill-color": buildParishFillPaint({
                landColour: LAND_LIGHT,
                selectedIds: parishHighlight?.ids ?? [],
                selectedColour: parishHighlight?.colour ?? "",
              }),
              "fill-opacity": 1,
              // MapLibre's real paint type (DataDrivenPropertyValueSpecification)
              // lives in an undeclared transitive package — narrow the cast
              // through unknown rather than pull that package in for one type.
            } as unknown as NonNullable<
              Extract<LayerProps, { type: "fill" }>["paint"]
            >
          }
          type="fill"
        />
        <Layer
          id={PARISH_LINE_LAYER_ID}
          paint={{
            "line-color": LAND_LINE_LIGHT,
            "line-width": 1.4,
          }}
          type="line"
        />
      </Source>
      {children}
    </MapLibreMap>
  );
}
