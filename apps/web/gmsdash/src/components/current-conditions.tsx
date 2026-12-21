import { StatTile } from "@barrelsgd/admin-kit/components/stat-tile";
import type { GmsProLatestMetar } from "@barrelsgd/api-client";
import { Cloud, Eye, Plane, Wind } from "lucide-react";
import { OfficialProduct } from "@/components/official-product";
import { TAF_ISSUER } from "@/components/taf-list";
import {
  ageMinutes,
  ageText,
  categoryText,
  ceilingText,
  gustText,
  METAR_STALE_MINUTES,
  needsAttention,
  visibilityText,
  windText,
} from "@/lib/conditions";

export interface CurrentConditionsProps {
  /** The latest accepted METAR; null when the call failed. */
  metar: GmsProLatestMetar | null;
  /** Epoch ms used for the age of the observation. */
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
  const age = ageMinutes(metar.observed_at, now);
  const stale = age !== null && age > METAR_STALE_MINUTES;
  const category = metar.flight_category;
  return (
    <OfficialProduct
      issuedAt={metar.observed_at}
      issuer={TAF_ISSUER}
      title={`Current conditions, METAR ${metar.icao}`}
    >
      {stale ? (
        <p className="text-destructive text-sm font-medium" role="alert">
          This report is {ageText(age)}. It may no longer reflect conditions at{" "}
          {metar.icao}.
        </p>
      ) : (
        age !== null && (
          <p className="text-muted-foreground text-sm">
            Observed {ageText(age)}.
          </p>
        )
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
        <StatTile
          icon={<Plane />}
          label="Flight category"
          status={categoryText(category)}
          statusTone={needsAttention(category) ? "attention" : "neutral"}
          value={category ?? "No value"}
        />
        <StatTile
          icon={<Wind />}
          label="Wind"
          status={gustText(metar.wind)}
          value={windText(metar.wind)}
        />
        <StatTile
          icon={<Eye />}
          label="Visibility"
          value={visibilityText(metar.visibility_m)}
        />
        <StatTile
          icon={<Cloud />}
          label="Ceiling"
          value={ceilingText(metar.ceiling_ft)}
        />
      </div>
      <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
        {metar.raw_text}
      </pre>
    </OfficialProduct>
  );
}
