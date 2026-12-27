const MANUAL =
  "https://community.wmo.int/site/knowledge-hub/programmes-and-initiatives/wmo-information-system-wis/wis-publications/about-manual-codes-volume-";
const TABLES: Record<string, string> = {
  wind_indicator: "1855",
  precip_indicator: "1819",
  station_wx_indicator: "1860",
  cloud_base: "1600",
  visibility: "4377",
  visibility_km: "4377",
  total_cloud: "2700",
  wind_dir: "0877",
  air_temp: "3845",
  dew_point: "3845",
  precip_amount: "3590",
  precip_period: "4019",
  present_wx: "4677",
  past_wx_1: "4561",
  past_wx_2: "4561",
  low_cloud_amount: "2700",
  low_cloud_type: "0513",
  mid_cloud_type: "0515",
  high_cloud_type: "0509",
  s3_state_of_sky: "0430",
  s3_cloud_dir_low: "0700",
  s3_cloud_dir_mid: "0700",
  s3_cloud_dir_high: "0700",
  s3_group_909: "3552 / 0833",
  pressure_tendency: "0200",
};
const LAYER = /^s3_layer[1-4]_(amount|height|form)$/u;
const LAYER_TABLES: Record<string, string> = {
  amount: "2700",
  height: "1677",
  form: "0500",
};
const SOURCES = {
  bufr: [`${MANUAL}i2/latest-version`, "WMO I.2 · BUFR"],
  iwxxm: ["https://wmo.int/iwxxm", "WMO · IWXXM"],
  metar_text: [`${MANUAL}i1`, "WMO I.1 · FM 15 and FM 16"],
  regional: [`${MANUAL}ii`, "WMO II · Regional procedures"],
  synop: [`${MANUAL}i1`, "WMO I.1 · FM 12"],
} as const;

function reference(field: string, code?: string) {
  if (code === "timing_with_zero_rain")
    return [
      "https://www.wxdata.metoffice.gov.ag/Training/Guide%20to%20Surface%20Weather%20Observations.pdf#page=82",
      "Caribbean guide · 909",
    ] as const;
  // iR against the rain group, or ix against the weather group.
  if (code === "indicator_conflict" && field === "present_wx")
    return [`${MANUAL}i1`, "WMO table 1860"] as const;
  if (code === "indicator_conflict" || code === "dual_rainfall_unverified")
    return [`${MANUAL}i1`, "WMO 1819 · FM 12 §§12.2.5, 12.4.8"] as const;
  if (code === "missing_station_pressure" || code === "missing_24h_rainfall")
    return SOURCES.bufr;
  if (
    field === "bufr" ||
    field === "iwxxm" ||
    field === "metar_text" ||
    field === "regional" ||
    field === "synop"
  )
    return SOURCES[field];
  const layer = LAYER.exec(field)?.[1];
  let table = Object.hasOwn(TABLES, field) ? TABLES[field] : undefined;
  if (layer) table = LAYER_TABLES[layer];
  if (table) return [`${MANUAL}i1`, `WMO table ${table}`] as const;
  return null;
}

/** Field context only. A station warning is not a declaration of WMO noncompliance. */
export function RegisterReference({
  field,
  code,
}: {
  field?: string | null;
  code?: string;
}) {
  const source = reference(field ?? "", code);
  if (!source) return null;
  return (
    <>
      {" "}
      <a
        className="text-xs underline underline-offset-2"
        href={source[0]}
        rel="noopener noreferrer"
        target="_blank"
      >
        {source[1]}
      </a>
    </>
  );
}
