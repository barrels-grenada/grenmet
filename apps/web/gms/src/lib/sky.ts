import { MOON_PHASES } from "@barrelsgd/gms/products";

/** Grenada sun times and lunar phases, computed locally. */
const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const UNIX_EPOCH_JD = 2_440_587.5;
const J2000 = 2_451_545;
const SYNODIC_MONTH = 29.530_588_853;
/** A known new moon: 6 Jan 2000, 18:14 UTC. */
const NEW_MOON_JD = 2_451_550.1;

/** Point Salines, St George's. */
export const GRENADA = { latitude: 12.05, longitude: -61.75 } as const;

const toJulian = (date: Date) => date.getTime() / DAY_MS + UNIX_EPOCH_JD;
const fromJulian = (jd: number) => new Date((jd - UNIX_EPOCH_JD) * DAY_MS);

/** Sunrise and sunset (UTC instants) for a calendar day `YYYY-MM-DD`. */
export function sunTimes(
  isoDate: string,
  { latitude, longitude }: { latitude: number; longitude: number } = GRENADA
): { sunrise: Date; sunset: Date } {
  const noon = new Date(`${isoDate}T12:00:00Z`);
  // UTC noon already falls on a whole Julian day. Rounding up shifts it to tomorrow.
  const n = toJulian(noon) - J2000;
  const meanNoon = n - longitude / 360;
  const anomaly = (357.5291 + 0.985_600_28 * meanNoon) % 360;
  const m = anomaly * RAD;
  const centre =
    1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m);
  const lambda = ((anomaly + centre + 180 + 102.9372) % 360) * RAD;
  const transit =
    J2000 + meanNoon + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * lambda);
  const declination = Math.asin(Math.sin(lambda) * Math.sin(23.4397 * RAD));
  const phi = latitude * RAD;
  const hourAngle = Math.acos(
    (Math.sin(-0.833 * RAD) - Math.sin(phi) * Math.sin(declination)) /
      (Math.cos(phi) * Math.cos(declination))
  );
  const half = hourAngle / RAD / 360;
  return {
    sunrise: fromJulian(transit - half),
    sunset: fromJulian(transit + half),
  };
}

// Astronomical Algorithms, chapter 49. Keep the terms in sync with
// src/almanac/astro.py so the local calculation agrees with the stored days.
function quarterCorrection(
  m: number,
  mp: number,
  f: number,
  e: number,
  first: boolean
) {
  const w =
    0.003_06 -
    0.000_38 * e * Math.cos(m) +
    0.000_26 * Math.cos(mp) -
    0.000_02 * Math.cos(mp - m) +
    0.000_02 * Math.cos(mp + m) +
    0.000_02 * Math.cos(2 * f);
  return (
    -0.628_01 * Math.sin(mp) +
    0.171_72 * e * Math.sin(m) -
    0.011_83 * e * Math.sin(mp + m) +
    0.008_62 * Math.sin(2 * mp) +
    0.008_04 * Math.sin(2 * f) +
    0.004_54 * e * Math.sin(mp - m) +
    0.002_04 * e ** 2 * Math.sin(2 * m) -
    0.0018 * Math.sin(mp - 2 * f) -
    0.0007 * Math.sin(mp + 2 * f) -
    0.0004 * Math.sin(3 * mp) -
    0.000_34 * e * Math.sin(2 * mp - m) +
    0.000_32 * e * Math.sin(m + 2 * f) +
    0.000_32 * e * Math.sin(m - 2 * f) -
    0.000_28 * e ** 2 * Math.sin(mp + 2 * m) +
    0.000_27 * e * Math.sin(2 * mp + m) -
    0.000_05 * Math.sin(mp - m - 2 * f) +
    0.000_04 * Math.sin(2 * mp + 2 * f) -
    0.000_04 * Math.sin(mp + m + 2 * f) +
    0.000_04 * Math.sin(mp - 2 * m) +
    0.000_03 * Math.sin(mp + m - 2 * f) +
    0.000_03 * Math.sin(3 * m) +
    0.000_02 * Math.sin(2 * mp - 2 * f) +
    0.000_02 * Math.sin(mp - m + 2 * f) -
    0.000_02 * Math.sin(3 * mp + m) +
    (first ? w : -w)
  );
}

function newFullCorrection(
  m: number,
  mp: number,
  f: number,
  e: number,
  full: boolean
) {
  return (
    -(full ? 0.406_14 : 0.4072) * Math.sin(mp) +
    (full ? 0.173_02 : 0.172_41) * e * Math.sin(m) +
    (full ? 0.016_14 : 0.016_08) * Math.sin(2 * mp) +
    (full ? 0.010_43 : 0.010_39) * Math.sin(2 * f) +
    (full ? 0.007_34 : 0.007_39) * e * Math.sin(mp - m) -
    (full ? 0.005_15 : 0.005_14) * e * Math.sin(mp + m) +
    (full ? 0.002_09 : 0.002_08) * e ** 2 * Math.sin(2 * m) -
    0.001_11 * Math.sin(mp - 2 * f) -
    0.000_57 * Math.sin(mp + 2 * f) +
    0.000_56 * e * Math.sin(2 * mp + m) -
    0.000_42 * Math.sin(3 * mp) +
    0.000_42 * e * Math.sin(m + 2 * f) +
    0.000_38 * e * Math.sin(m - 2 * f) -
    0.000_24 * e * Math.sin(2 * mp - m) -
    0.000_07 * Math.sin(mp + 2 * m) +
    0.000_04 * Math.sin(2 * mp - 2 * f) +
    0.000_04 * Math.sin(3 * m) +
    0.000_03 * Math.sin(mp + m - 2 * f) +
    0.000_03 * Math.sin(2 * mp + 2 * f) -
    0.000_03 * Math.sin(mp + m + 2 * f) +
    0.000_03 * Math.sin(mp - m + 2 * f) -
    0.000_02 * Math.sin(mp - m - 2 * f) -
    0.000_02 * Math.sin(3 * mp + m) +
    0.000_02 * Math.sin(4 * mp)
  );
}

function planetaryCorrection(k: number, t: number) {
  return (
    0.000_325 * Math.sin(RAD * (299.77 + 0.107_408 * k - 0.009_173 * t ** 2)) +
    0.000_165 * Math.sin(RAD * (251.88 + 0.016_321 * k)) +
    0.000_164 * Math.sin(RAD * (251.83 + 26.651_886 * k)) +
    0.000_126 * Math.sin(RAD * (349.42 + 36.412_478 * k)) +
    0.000_11 * Math.sin(RAD * (84.66 + 18.206_239 * k)) +
    0.000_062 * Math.sin(RAD * (141.74 + 53.303_771 * k)) +
    0.000_06 * Math.sin(RAD * (207.14 + 2.453_732 * k)) +
    0.000_056 * Math.sin(RAD * (154.84 + 7.306_86 * k)) +
    0.000_047 * Math.sin(RAD * (34.52 + 27.261_239 * k)) +
    0.000_042 * Math.sin(RAD * (207.19 + 0.121_824 * k)) +
    0.000_04 * Math.sin(RAD * (291.34 + 1.844_379 * k)) +
    0.000_037 * Math.sin(RAD * (161.72 + 24.198_154 * k)) +
    0.000_035 * Math.sin(RAD * (239.56 + 25.513_099 * k)) +
    0.000_023 * Math.sin(RAD * (331.55 + 3.592_518 * k))
  );
}

/** UTC instant of a principal phase, counting quarters from 6 January 2000. */
function principalPhaseUtc(quarter: number): Date {
  const k = quarter / 4;
  const t = k / 1236.85;
  const mean =
    2_451_550.097_65 +
    SYNODIC_MONTH * k +
    0.000_133_7 * t ** 2 -
    0.000_000_15 * t ** 3 +
    0.000_000_000_73 * t ** 4;
  const e = 1 - 0.002_516 * t - 0.000_007_4 * t ** 2;
  const m =
    RAD *
    (2.5534 + 29.105_356_7 * k - 0.000_001_4 * t ** 2 - 0.000_000_11 * t ** 3);
  const mp =
    RAD *
    (201.5643 +
      385.816_935_28 * k +
      0.010_758_2 * t ** 2 +
      0.000_012_38 * t ** 3 -
      0.000_000_058 * t ** 4);
  const f =
    RAD *
    (160.7108 +
      390.670_502_84 * k -
      0.001_611_8 * t ** 2 -
      0.000_002_27 * t ** 3 +
      0.000_000_011 * t ** 4);
  const node =
    RAD *
    (124.7746 -
      1.563_755_88 * k +
      0.002_067_2 * t ** 2 +
      0.000_002_15 * t ** 3);
  const phase = ((quarter % 4) + 4) % 4;
  const correction =
    phase % 2 === 1
      ? quarterCorrection(m, mp, f, e, phase === 1)
      : newFullCorrection(m, mp, f, e, phase === 2);
  const jde =
    mean + correction - 0.000_17 * Math.sin(node) + planetaryCorrection(k, t);
  const years = 100 * t;
  const deltaT = 62.92 + 0.322_17 * years + 0.005_589 * years ** 2;
  return fromJulian(jde - deltaT / 86_400);
}

// Grenada midnight is 04:00 UTC all year.
const grenadaDay = (date: Date) =>
  Math.floor((date.getTime() - 4 * 3_600_000) / DAY_MS);
const FIRST_NEW_MOON_DAY = Date.UTC(2000, 0, 6) / DAY_MS;

/** Name for the whole Grenada day and approximate lit fraction at the instant. */
export function moonPhase(date: Date): { name: string; illumination: number } {
  const day = grenadaDay(date);
  const quarter = Math.round(((day - FIRST_NEW_MOON_DAY) * 4) / SYNODIC_MONTH);
  const event = grenadaDay(principalPhaseUtc(quarter));
  const index = 2 * quarter + Math.sign(day - event);
  const name = MOON_PHASES.at(index % MOON_PHASES.length) ?? MOON_PHASES[0];
  const age = ((((toJulian(date) - NEW_MOON_JD) / SYNODIC_MONTH) % 1) + 1) % 1;
  return { name, illumination: (1 - Math.cos(2 * Math.PI * age)) / 2 };
}
