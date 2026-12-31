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

/** A time further ahead than this is a typing mistake, not a current report. */
const FUTURE_TOLERANCE_MS = 15 * 60_000;

/** The METAR a register row carries: the text typed in a SYNOP entry's
 *  `metar_text` (flat or under `workbook`), or the code of a METAR or SPECI. */
function metarText(row: RegisterObservationRead): string {
  if (row.kind !== "SYNOP") {
    return row.raw_tac?.trim() ?? "";
  }
  const nested = row.body?.workbook;
  const workbook =
    typeof nested === "object" && nested !== null && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : row.body;
  const typed = workbook?.metar_text;
  return typeof typed === "string" ? typed.trim() : "";
}

/** Newest accepted METAR for the aerodrome, or `null`. The same rule as
 *  `_LATEST_METAR` in the API (`eregister/gmspro_router.py`): an original with
 *  a correction that is not rejected is skipped, and so is a future time.
 *  `observations` must hold every state, so a pending correction is seen. */
export function pickLatestMetar(
  observations: RegisterObservationRead[],
  aerodrome: string,
  now: Date = new Date()
): LatestMetar | null {
  const corrected = new Set(
    observations
      .filter((item) => item.state !== "rejected" && item.supersedes_id)
      .map((item) => item.supersedes_id)
  );
  const latest = now.getTime() + FUTURE_TOLERANCE_MS;
  const match = observations
    .filter(
      (item) =>
        item.state === "accepted" &&
        !corrected.has(item.id) &&
        (item.aerodrome_icao === aerodrome ||
          item.station_id === TGPY_STATION_ID) &&
        new Date(item.observed_at).getTime() <= latest &&
        metarText(item) !== ""
    )
    .sort(
      (a, b) =>
        new Date(b.observed_at).getTime() - new Date(a.observed_at).getTime() ||
        Date.parse(b.created_at) - Date.parse(a.created_at)
    )[0];
  if (!match) {
    return null;
  }
  const raw = metarText(match);
  return { ...decodeMetar(raw), observedAt: match.observed_at, raw };
}
