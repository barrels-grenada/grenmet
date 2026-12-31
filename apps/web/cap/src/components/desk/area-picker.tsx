"use client";

import type {
  CapAreaCreate,
  CapSeverity,
  GmsCataloguePublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { booleanPointInPolygon } from "@turf/boolean-point-in-polygon";
import { Check, RotateCcw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useMemo, useState } from "react";
import type { MapLayerMouseEvent } from "react-map-gl/maplibre";
import { Layer, Source } from "react-map-gl/maplibre";
import { useGmsCatalogue } from "@/components/desk/gms-catalogue";
import { GRENADA_PARISH_BOUNDARIES } from "@/data/grenada-boundaries";
import type { AreaSelection } from "@/lib/desk/area-restore";
import { restoreAreaSelection } from "@/lib/desk/area-restore";
import type { CircleArea } from "@/lib/desk/cap/cap-areas";
import {
  buildCircleArea,
  buildGeocodeArea,
  buildPolygonArea,
  circleToRingCoordinates,
  parishNames,
} from "@/lib/desk/cap/cap-areas";
import { SEVERITY_HEX } from "@/lib/desk/cap/cap-severity";
import { CapMap, PARISH_FILL_LAYER_ID } from "./cap-map";

type AreaMode = "GEOCODE" | "CIRCLE" | "POLYGON";

const MODES: { label: string; value: AreaMode }[] = [
  { label: "Parishes", value: "GEOCODE" },
  { label: "Circle", value: "CIRCLE" },
  { label: "Polygon", value: "POLYGON" },
];

export interface AreaPickerProps {
  /** A saved draft's areas: restored into the picker, or kept as saved. */
  initialAreas?: CapAreaCreate[];
  onAreasChange: (areas: CapAreaCreate[]) => void;
  severity: CapSeverity;
}

/**
 * CAP's area model has three real shapes — geocode, circle, polygon — and the
 * legacy tool (a raw lat/lon text field) only ever exposed them as typing.
 * This picks one shape at a time and renders it on the real bundled Grenada
 * boundary map. Every mode ends in a plain CapAreaCreate[] the parent form
 * posts as-is; there is no separate "visual" model to keep in sync.
 */
export function AreaPicker({
  initialAreas,
  onAreasChange,
  severity,
}: AreaPickerProps) {
  const catalogue = useGmsCatalogue();
  const [start] = useState<AreaSelection>(() =>
    restoreAreaSelection(catalogue, initialAreas ?? [])
  );
  const [kept, setKept] = useState<CapAreaCreate[] | null>(
    start.kind === "kept" ? start.areas : null
  );
  const [mode, setMode] = useState<AreaMode>(
    start.kind === "CIRCLE" || start.kind === "POLYGON" ? start.kind : "GEOCODE"
  );
  const [parishIds, setParishIds] = useState<string[]>(
    start.kind === "GEOCODE" ? start.parishIds : []
  );
  const [circle, setCircle] = useState<CircleArea | null>(
    start.kind === "CIRCLE" ? start.circle : null
  );
  const [polygonPoints, setPolygonPoints] = useState<[number, number][]>(
    start.kind === "POLYGON" ? start.points : []
  );
  const [areaDescEdited, setAreaDescEdited] = useState<string | null>(
    start.kind === "GEOCODE" ||
      start.kind === "CIRCLE" ||
      start.kind === "POLYGON"
      ? start.areaDesc
      : null
  );
  const inputId = useId();

  const autoDesc = useMemo(() => {
    if (mode === "GEOCODE") {
      return parishNames(catalogue, parishIds).join(", ");
    }
    if (mode === "CIRCLE" && circle) {
      const parish = parishAt(catalogue, circle.lon, circle.lat);
      const centre = `${circle.lat.toFixed(2)}°N, ${Math.abs(circle.lon).toFixed(2)}°W`;
      return `${circle.radiusKm} km radius${parish ? ` near ${parish}` : ""} (${centre})`;
    }
    if (mode === "POLYGON" && polygonPoints.length >= 3) {
      return `Custom area (${polygonPoints.length}-point polygon)`;
    }
    return "";
  }, [catalogue, mode, parishIds, circle, polygonPoints]);

  const areaDesc = areaDescEdited ?? autoDesc;

  const areas = useMemo<CapAreaCreate[]>(() => {
    if (kept) {
      return kept;
    }
    if (mode === "GEOCODE") {
      const area = buildGeocodeArea(catalogue, parishIds);
      return area ? [{ ...area, area_desc: areaDesc || area.area_desc }] : [];
    }
    if (mode === "CIRCLE" && circle) {
      return [buildCircleArea(circle, areaDesc || autoDesc)];
    }
    if (mode === "POLYGON" && polygonPoints.length >= 3) {
      const area = buildPolygonArea(polygonPoints, areaDesc || autoDesc);
      return area ? [area] : [];
    }
    return [];
  }, [
    kept,
    catalogue,
    mode,
    parishIds,
    circle,
    polygonPoints,
    areaDesc,
    autoDesc,
  ]);

  useEffect(() => {
    onAreasChange(areas);
  }, [areas, onAreasChange]);

  function switchMode(next: AreaMode) {
    setMode(next);
    setAreaDescEdited(null);
  }

  function toggleParish(id: string) {
    setAreaDescEdited(null);
    setParishIds((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  }

  const fillColor = severity ? SEVERITY_HEX[severity] : SEVERITY_HEX.Unknown;

  if (kept) {
    return (
      <div className="space-y-3 rounded-lg border p-4">
        <p className="text-body-sm font-medium">
          Kept as saved ({kept.length} area{kept.length === 1 ? "" : "s"})
        </p>
        <ul className="text-body-sm list-disc space-y-1 pl-5">
          {kept.map((area) => (
            <li key={JSON.stringify(area)}>
              {area.area_desc}{" "}
              <span className="text-muted-foreground">
                ({area.kind ?? "AREA"})
              </span>
            </li>
          ))}
        </ul>
        <p className="text-body-sm text-muted-foreground">
          These areas cannot be shown in the picker, so they are saved
          unchanged. To change them, draw the areas again.
        </p>
        <Button
          onClick={() => setKept(null)}
          size="sm"
          type="button"
          variant="outline"
        >
          Draw the areas again
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-gm-surface-muted flex w-fit gap-1 rounded-lg p-1">
        {MODES.map((item) => (
          <button
            aria-pressed={mode === item.value}
            className="text-body-sm leading-body-sm relative rounded-md px-3.5 py-1.5 font-semibold"
            key={item.value}
            onClick={() => switchMode(item.value)}
            type="button"
          >
            {mode === item.value ? (
              <motion.span
                className="bg-card shadow-card absolute inset-0 rounded-md"
                layoutId="area-mode-fill"
                transition={{ type: "spring", stiffness: 500, damping: 34 }}
              />
            ) : null}
            <span
              className="relative z-10"
              style={{
                color:
                  mode === item.value
                    ? "var(--gm-navy)"
                    : "var(--gm-text-secondary)",
              }}
            >
              {item.label}
            </span>
          </button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <AnimatePresence initial={false}>
          {mode === "GEOCODE" ? (
            <ModeFade key="geocode-list">
              <div className="flex flex-col gap-1.5">
                {catalogue.parishes.map((parish) => {
                  const selected = parishIds.includes(parish.id);
                  return (
                    <button
                      aria-pressed={selected}
                      className="text-body-sm leading-body-sm flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left"
                      key={parish.id}
                      onClick={() => toggleParish(parish.id)}
                      style={{
                        borderColor: selected ? fillColor : "var(--gm-border)",
                        background: selected
                          ? `color-mix(in srgb, ${fillColor} 10%, var(--gm-surface-page))`
                          : "var(--gm-surface-page)",
                        color: selected
                          ? fillColor
                          : "var(--gm-text-secondary)",
                        fontWeight: selected ? 700 : 500,
                      }}
                      type="button"
                    >
                      {parish.short_name}
                      {selected ? (
                        <Check aria-hidden="true" className="size-3.5" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </ModeFade>
          ) : null}

          {mode === "CIRCLE" ? (
            <ModeFade key="circle-controls">
              <div className="flex flex-col gap-3">
                <p className="text-body-sm text-gm-text-muted leading-body-sm">
                  Click the map to place the centre.
                </p>
                {circle ? (
                  <div className="space-y-2">
                    <Label htmlFor={`${inputId}-radius`}>
                      Radius — {circle.radiusKm} km
                    </Label>
                    <input
                      className="w-full"
                      id={`${inputId}-radius`}
                      max={50}
                      min={1}
                      onChange={(event) =>
                        setCircle((prev) =>
                          prev
                            ? { ...prev, radiusKm: Number(event.target.value) }
                            : prev
                        )
                      }
                      step={1}
                      type="range"
                      value={circle.radiusKm}
                    />
                    <p className="text-gm-text-muted text-micro leading-micro font-mono">
                      circle: {circle.lat.toFixed(4)},{circle.lon.toFixed(4)}{" "}
                      {circle.radiusKm}
                    </p>
                  </div>
                ) : (
                  <p className="text-body-sm text-gm-text-secondary leading-body-sm">
                    No centre placed yet.
                  </p>
                )}
              </div>
            </ModeFade>
          ) : null}

          {mode === "POLYGON" ? (
            <ModeFade key="polygon-controls">
              <div className="flex flex-col gap-3">
                <p className="text-body-sm text-gm-text-muted leading-body-sm">
                  Click the map to add vertices; a shape needs at least 3.
                </p>
                <p className="text-gm-text-secondary text-micro leading-micro font-mono">
                  {polygonPoints.length} point
                  {polygonPoints.length === 1 ? "" : "s"}
                </p>
                <Button
                  disabled={polygonPoints.length === 0}
                  onClick={() => setPolygonPoints((prev) => prev.slice(0, -1))}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <RotateCcw aria-hidden="true" />
                  Remove last point
                </Button>
                <Button
                  disabled={polygonPoints.length === 0}
                  onClick={() => setPolygonPoints([])}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  Clear
                </Button>
              </div>
            </ModeFade>
          ) : null}
        </AnimatePresence>

        <div className="space-y-2">
          <AreaMap
            circle={circle}
            fillColor={fillColor}
            mode={mode}
            onCircleClick={(lat, lon) =>
              setCircle((prev) => ({ lat, lon, radiusKm: prev?.radiusKm ?? 5 }))
            }
            onParishClick={toggleParish}
            onPolygonClick={(lon, lat) =>
              setPolygonPoints((prev) => [...prev, [lon, lat]])
            }
            parishIds={parishIds}
            polygonPoints={polygonPoints}
          />
          <div className="bg-gm-surface-panel rounded-md px-3 py-2">
            <Label
              className="text-gm-text-muted text-micro"
              htmlFor={`${inputId}-desc`}
            >
              Area in words
            </Label>
            <Input
              className="text-body-sm mt-1 border-none bg-transparent p-0 shadow-none focus-visible:ring-0"
              id={`${inputId}-desc`}
              onChange={(event) => setAreaDescEdited(event.target.value)}
              placeholder="Describe the area…"
              value={areaDesc}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function ModeFade({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      initial={{ opacity: 0, y: 4 }}
      transition={{ duration: 0.15 }}
    >
      {children}
    </motion.div>
  );
}

function parishAt(
  catalogue: GmsCataloguePublic,
  lon: number,
  lat: number
): string | undefined {
  const feature = GRENADA_PARISH_BOUNDARIES.features.find((candidate) =>
    booleanPointInPolygon([lon, lat], candidate)
  );
  return feature
    ? catalogue.parishes.find((parish) => parish.id === feature.properties.id)
        ?.short_name
    : undefined;
}

function AreaMap({
  mode,
  parishIds,
  fillColor,
  circle,
  polygonPoints,
  onParishClick,
  onCircleClick,
  onPolygonClick,
}: {
  circle: CircleArea | null;
  fillColor: string;
  mode: AreaMode;
  onCircleClick: (lat: number, lon: number) => void;
  onParishClick: (id: string) => void;
  onPolygonClick: (lon: number, lat: number) => void;
  parishIds: string[];
  polygonPoints: [number, number][];
}) {
  function handleClick(event: MapLayerMouseEvent) {
    if (mode === "GEOCODE") {
      const id = event.features?.[0]?.properties?.id as string | undefined;
      if (id) {
        onParishClick(id);
      }
      return;
    }
    if (mode === "CIRCLE") {
      onCircleClick(event.lngLat.lat, event.lngLat.lng);
      return;
    }
    onPolygonClick(event.lngLat.lng, event.lngLat.lat);
  }

  const circleRing =
    mode === "CIRCLE" && circle ? circleToRingCoordinates(circle) : null;

  return (
    <div className="border-gm-border overflow-hidden rounded-lg border">
      <CapMap
        cursor={mode === "GEOCODE" ? "pointer" : "crosshair"}
        height={320}
        interactiveLayerIds={mode === "GEOCODE" ? [PARISH_FILL_LAYER_ID] : []}
        onClick={handleClick}
        parishHighlight={
          mode === "GEOCODE" ? { ids: parishIds, colour: fillColor } : undefined
        }
      >
        {circleRing ? (
          <Source
            data={{
              type: "Feature",
              properties: {},
              geometry: { type: "Polygon", coordinates: [circleRing] },
            }}
            id="cap-circle"
            type="geojson"
          >
            <Layer
              id="cap-circle-fill"
              paint={{ "fill-color": fillColor, "fill-opacity": 0.28 }}
              type="fill"
            />
            <Layer
              id="cap-circle-line"
              paint={{
                "line-color": fillColor,
                "line-width": 2,
                "line-dasharray": [2, 2],
              }}
              type="line"
            />
          </Source>
        ) : null}
        {mode === "POLYGON" && polygonPoints.length >= 3 ? (
          <Source
            data={{
              type: "Feature",
              properties: {},
              geometry: {
                type: "Polygon",
                coordinates: [[...polygonPoints, ...polygonPoints.slice(0, 1)]],
              },
            }}
            id="cap-polygon"
            type="geojson"
          >
            <Layer
              id="cap-polygon-fill"
              paint={{ "fill-color": "#33a1fd", "fill-opacity": 0.3 }}
              type="fill"
            />
            <Layer
              id="cap-polygon-line"
              paint={{ "line-color": "#0b6bbd", "line-width": 2 }}
              type="line"
            />
          </Source>
        ) : null}
        {mode === "POLYGON" &&
        polygonPoints.length > 0 &&
        polygonPoints.length < 3 ? (
          <Source
            data={{
              type: "Feature",
              properties: {},
              geometry: { type: "LineString", coordinates: polygonPoints },
            }}
            id="cap-polygon-draft"
            type="geojson"
          >
            <Layer
              id="cap-polygon-draft-line"
              paint={{
                "line-color": "#0b6bbd",
                "line-width": 2,
                "line-dasharray": [2, 2],
              }}
              type="line"
            />
          </Source>
        ) : null}
      </CapMap>
    </div>
  );
}
