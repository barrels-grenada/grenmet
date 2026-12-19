import type { RegisterObservationRead } from "@barrelsgd/api-client";

/** WMO station index of Maurice Bishop International (TGPY). */
export const TGPY_STATION_ID = "78958";

export interface LatestMetar {
  observedAt: string;
  qnh: string | null;
  raw: string;
  temperature: string | null;
  wind: string | null;
}

const WIND = /\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)\b/u;
const TEMPERATURE = /\b(M?\d{2})\/(?:M?\d{2})?\b/u;
const QNH_HPA = /\bQ(\d{4})\b/u;
const QNH_INHG = /\bA(\d{4})\b/u;

function signed(value: string): string {
  return value.startsWith("M")
    ? `-${Number(value.slice(1))}`
    : String(Number(value));
}

/** Pull wind, temperature and pressure out of the coded METAR text. Each
 *  field is `null` when the report does not carry it; nothing is guessed. */
export function decodeMetar(
  raw: string
): Omit<LatestMetar, "observedAt" | "raw"> {
  const wind = WIND.exec(raw);
  const temperature = TEMPERATURE.exec(raw);
  const hpa = QNH_HPA.exec(raw);
  const inhg = QNH_INHG.exec(raw);
  const unit = wind?.[4] === "MPS" ? "m/s" : "kt";
  const gust = wind?.[3] ? ` G${Number(wind[3])}` : "";
  let qnh: string | null = null;
  if (hpa?.[1]) {
    qnh = String(Number(hpa[1]));
  } else if (inhg?.[1]) {
    qnh = `${inhg[1].slice(0, 2)}.${inhg[1].slice(2)} inHg`;
  }
  return {
    qnh,
    temperature: temperature?.[1] ? `${signed(temperature[1])} °C` : null,
    wind: wind
      ? `${wind[1] === "VRB" ? "VRB" : `${wind[1]}°`} ${Number(wind[2])}${gust} ${unit}`
      : null,
  };
}

/** Newest METAR for the aerodrome that has coded text, or `null`. */
export function pickLatestMetar(
  observations: RegisterObservationRead[],
  aerodrome: string
): LatestMetar | null {
  const match = observations
    .filter(
      (item) =>
        item.kind === "METAR" &&
        (item.aerodrome_icao === aerodrome ||
          item.station_id === TGPY_STATION_ID) &&
        Boolean(item.raw_tac?.trim())
    )
    .sort(
      (a, b) =>
        new Date(b.observed_at).getTime() - new Date(a.observed_at).getTime()
    )[0];
  if (!match?.raw_tac) {
    return null;
  }
  const raw = match.raw_tac.trim();
  return { ...decodeMetar(raw), observedAt: match.observed_at, raw };
}
