import type { ProductKind, ProductValues } from "@barrelsgd/gms/products";
import { isRainChanceNotGiven } from "@barrelsgd/gms/products";
import { wallClockLabel } from "@/lib/clock";

export type ReportIcon =
  | "chance"
  | "high"
  | "low"
  | "rain"
  | "swell"
  | "time"
  | "visibility"
  | "waves"
  | "wind";

export interface ReportFact {
  icon: ReportIcon;
  label: string;
  value: string;
}

/** What the top of a report says at a glance, and which fields it covers. */
export interface ReportSummary {
  facts: ReportFact[];
  headline: string | null;
  /** Keys shown at the top, so the sections below never repeat them. */
  shown: ReadonlySet<string>;
}

/** "Moderate to rough; waves 1.8–2.4 m (6–8 ft); swell E", as FastAPI writes it. */
const SEA_TEXT = /^([^;]+); waves ([^;]+)(?:; swell ([^;]+))?$/u;

const temperature = (value: string | undefined) =>
  value?.trim() ? `${value.trim()}\u00a0°C` : undefined;
const percent = (value: string | undefined) =>
  value?.trim() ? `${value.trim()}%` : undefined;

type Candidate = [key: string, icon: ReportIcon, label: string, value?: string];

/** Every word and figure is the issue's own: nothing is rounded or converted. */
export function reportSummary(
  kind: ProductKind,
  values: ProductValues
): ReportSummary {
  let headline: string | undefined;
  let headlineKey = "";
  let candidates: Candidate[] = [];
  if (kind === "marine-forecast") {
    const [, state, waves, swell] =
      SEA_TEXT.exec(values.seaState?.trim() ?? "") ?? [];
    headline = state ?? values.seaState;
    headlineKey = "seaState";
    candidates = [
      ["seaState", "waves", "Waves", waves],
      ["wind", "wind", "Wind", values.wind],
      ["seaState", "swell", "Swell from", swell],
      ["visibility", "visibility", "Visibility", values.visibility],
    ];
  } else if (kind === "morning" || kind === "midday" || kind === "evening") {
    headline = values.summary;
    headlineKey = "summary";
    candidates = [
      ["maxTemperature", "high", "Maximum", temperature(values.maxTemperature)],
      ["minTemperature", "low", "Minimum", temperature(values.minTemperature)],
      [
        "rainChance",
        "rain",
        "Chance of rain",
        isRainChanceNotGiven("rainChance", values.rainChance)
          ? ""
          : values.rainChance,
      ],
      ["wind", "wind", "Wind", values.wind],
    ];
    // Tonight has no maximum: the evening paper leaves it out too.
    if (kind === "evening") candidates.shift();
  } else if (kind === "outlook") {
    headline = values.specialInterest;
    headlineKey = "specialInterest";
    candidates = [
      [
        "formationChance48h",
        "chance",
        "Formation chance, 48 hours",
        percent(values.formationChance48h),
      ],
      [
        "formationChance7d",
        "chance",
        "Formation chance, 7 days",
        percent(values.formationChance7d),
      ],
    ];
  } else if (kind !== "climate-bulletin") {
    headline = values.notice;
    headlineKey = "notice";
    candidates = [
      ["likelihood", "chance", "Likelihood", values.likelihood],
      ["impact", "high", "Impact level", values.impact],
    ];
  }
  if (values.nextUpdate?.trim())
    candidates.push([
      "nextUpdate",
      "time",
      "Next update",
      wallClockLabel(values.nextUpdate),
    ]);
  const present = candidates.filter(([, , , value]) => value?.trim());
  const shown = new Set(present.map(([key]) => key));
  if (headline?.trim()) shown.add(headlineKey);
  return {
    facts: present.map(([, icon, label, value = ""]) => ({
      icon,
      label,
      value,
    })),
    headline: headline?.trim() || null,
    shown,
  };
}

export interface ReportTide {
  height: string | null;
  isHigh: boolean;
  time: string;
}

/** The tides typed into the issue, in the order of the paper. */
export function reportTides(values: ProductValues): ReportTide[] {
  return [1, 2, 3, 4].flatMap((slot) => {
    const time = values[`tide${slot}Time`]?.trim();
    const type = values[`tide${slot}Type`]?.trim();
    if (!(time && type)) return [];
    return [
      {
        height: values[`tide${slot}Height`]?.trim() || null,
        isHigh: type === "High",
        time,
      },
    ];
  });
}
