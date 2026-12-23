import type {
  CaseDetail,
  CaseRiskAssessmentPublic,
  CaseRiskBand,
  CaseRiskGridPublic,
  CaseStatus,
  FactorCategory,
} from "@barrelsgd/api-client";

/** The steps of an issue, in order, in the words the screens use. */
export const STEPS: readonly { name: string; status: CaseStatus }[] = [
  { name: "Reported", status: "reported" },
  { name: "Risk assessment", status: "assessing" },
  { name: "Investigation", status: "investigating" },
  { name: "Corrective actions", status: "actions" },
  { name: "Monitoring", status: "monitoring" },
  { name: "Closed", status: "closed" },
];

export function stepName(status: CaseStatus): string {
  return STEPS.find((s) => s.status === status)?.name ?? status;
}

export const BANDS: Record<CaseRiskBand, { meaning: string; name: string }> = {
  intolerable: {
    name: "Intolerable",
    meaning:
      "Stop or change the work until the risk is lower. Nobody can accept it.",
  },
  tolerable: {
    name: "Tolerable",
    meaning:
      "Lower the risk where you can. A manager then decides whether to accept what is left.",
  },
  acceptable: {
    name: "Acceptable",
    meaning: "Nothing more is needed. Keep watching it.",
  },
};

/**
 * What each level of the ICAO example grid means, in our own plain words after
 * Doc 9859. An organisation with its own grid has its own meanings, which the
 * API does not hold yet, so these are shown for the example grid only.
 */
const LIKELIHOOD_MEANING: Record<number, string> = {
  5: "Likely to happen many times. It has happened often.",
  4: "Likely to happen sometimes. It has happened now and then.",
  3: "Unlikely, but possible. It has happened rarely.",
  2: "Very unlikely. Nobody knows of it happening.",
  1: "Almost impossible to imagine happening.",
};
const SEVERITY_MEANING: Record<string, string> = {
  A: "Deaths, or an aircraft or equipment destroyed.",
  B: "Serious injury, major damage, or staff pushed beyond what they can handle safely.",
  C: "A serious incident or injuries. Safety margins clearly smaller.",
  D: "A minor incident, a nuisance, or limits on how work is done.",
  E: "Little or no effect.",
};

export function likelihoodMeaning(grid: CaseRiskGridPublic, value: number) {
  return grid.custom ? undefined : LIKELIHOOD_MEANING[value];
}

export function severityMeaning(grid: CaseRiskGridPublic, code: string) {
  return grid.custom ? undefined : SEVERITY_MEANING[code];
}

export const FACTOR_CATEGORIES: Record<FactorCategory, string> = {
  human_factors: "People",
  procedures: "Procedures",
  equipment: "Equipment",
  environment: "Surroundings and weather",
  organisation: "Organisation",
  training: "Training",
  communication: "Communication",
  supervision: "Supervision",
};

export function latestRisk(
  issue: Pick<CaseDetail, "risk_assessments">,
  kind: CaseRiskAssessmentPublic["kind"]
): CaseRiskAssessmentPublic | undefined {
  return issue.risk_assessments.findLast((a) => a.kind === kind);
}

/** The risk as it stands: the newest assessment of either kind. FastAPI sends the oldest first. */
export function currentRisk(issue: Pick<CaseDetail, "risk_assessments">) {
  return issue.risk_assessments.at(-1);
}

/** The risk after the measures, unless the issue was rated anew before measures since. */
export function riskLeft(issue: Pick<CaseDetail, "risk_assessments">) {
  const newest = currentRisk(issue);
  return newest?.kind === "residual" ? newest : undefined;
}

const ZONE = "America/Grenada";

/** Today's date in Grenada as `YYYY-MM-DD`. */
export function grenadaToday(now = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: ZONE });
}

export function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: ZONE,
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** A date without a time (`YYYY-MM-DD`), which no time zone may shift. */
export function day(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    dateStyle: "medium",
  });
}

/** An instant as the value of a `datetime-local` field, in Grenada time. */
export function localInput(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso)
    .toLocaleString("sv-SE", {
      timeZone: ZONE,
      dateStyle: "short",
      timeStyle: "short",
    })
    .replace(" ", "T");
}

const DAY_MS = 86_400_000;

/** Whole days from `today` to `due`; negative once it is late. */
export function daysLeft(due: string, today: string): number {
  return Math.round((Date.parse(due) - Date.parse(today)) / DAY_MS);
}

export function dueWords(due: string, today: string): string {
  const left = daysLeft(due, today);
  if (left < -1) return `${-left} days late`;
  if (left === -1) return "1 day late";
  if (left === 0) return "Due today";
  if (left === 1) return "Due tomorrow";
  if (left <= 14) return `Due in ${left} days`;
  return `Due ${day(due)}`;
}
