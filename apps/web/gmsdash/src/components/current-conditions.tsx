import type { GmsProLatestMetar } from "@barrelsgd/api-client";
import { Cloud, Eye, Plane, Wind } from "lucide-react";
import { ObservationAge } from "@/components/observation-age";
import { OfficialProduct } from "@/components/official-product";
import { TAF_ISSUER } from "@/components/taf-list";
import { WeatherTile, WeatherTiles } from "@/components/weather-tiles";
import {
  categoryText,
  ceilingText,
  gustText,
  needsAttention,
  visibilityText,
  windText,
} from "@/lib/conditions";

export interface CurrentConditionsProps {
  /** The latest accepted METAR; null when the call failed. */
  metar: GmsProLatestMetar | null;
  /** Epoch ms the page was read, for the age of the observation. */
  now: number;
}

/**
 * Current conditions at TGPY, decoded from the latest accepted METAR and shown
 * with the raw report under it, as GMS issued it. This is the centre of the
 * dashboard: observed weather, never model output.
 */
export function CurrentConditions({
  metar: latest,
  now,
}: Readonly<CurrentConditionsProps>) {
  if (latest === null) {
    return (
      <p className="text-destructive text-sm" role="alert">
        The latest METAR could not be loaded just now. Try again in a moment.
      </p>
    );
  }
  const metar = latest.metar;
  if (!metar) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        No METAR has been accepted for TGPY yet.
      </p>
    );
  }
  const category = metar.flight_category;
  return (
    <OfficialProduct
      issuedAt={metar.observed_at}
      issuer={TAF_ISSUER}
      title={`Current conditions, METAR ${metar.icao}`}
    >
      <ObservationAge
        icao={metar.icao}
        observedAt={metar.observed_at}
        readAt={now}
      />
      <WeatherTiles>
        <WeatherTile
          icon={<Plane />}
          label="Flight category"
          status={categoryText(category, metar.ceiling_unknown)}
          statusTone={needsAttention(category) ? "attention" : "neutral"}
          value={category ?? "No value"}
        />
        <WeatherTile
          icon={<Wind />}
          label="Wind"
          status={gustText(metar.wind)}
          value={windText(metar.wind)}
        />
        <WeatherTile
          icon={<Eye />}
          label="Visibility"
          value={visibilityText(metar.visibility_m)}
        />
        <WeatherTile
          icon={<Cloud />}
          label="Ceiling"
          status={
            metar.ceiling_unknown ? "Cloud not fully reported" : undefined
          }
          value={ceilingText(metar)}
        />
      </WeatherTiles>
      <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
        {metar.raw_text}
      </pre>
    </OfficialProduct>
  );
}
