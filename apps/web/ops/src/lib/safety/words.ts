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

type Rated = Pick<CaseDetail, "reopened_at" | "risk_assessments">;

const HEIGHT: Record<CaseRiskBand, number> = {
  acceptable: 0,
  tolerable: 1,
  intolerable: 2,
};

/** Why the last rating after the measures does not count any more. */
export function outdated(issue: Rated): "reopened" | "worse" | undefined {
  const after = latestRisk(issue, "residual");
  const newest = currentRisk(issue);
  if (!(after && newest)) return;
  if (
    issue.reopened_at &&
    Date.parse(after.created_at) < Date.parse(issue.reopened_at)
  ) {
    return "reopened";
  }
  return HEIGHT[newest.band] > HEIGHT[after.band] ? "worse" : undefined;
}

/** The risk after the measures, while it still counts. */
export function riskLeft(issue: Rated) {
  return outdated(issue) ? undefined : latestRisk(issue, "residual");
}

/** A person in a sentence: "you", their name, or "a colleague". */
export type Who = (id: string, name: string | null | undefined) => string;

export function whoFor(me: string): Who {
  return (id, name) => (id === me ? "you" : (name ?? "a colleague"));
}

const ZONE = "America/Grenada";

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

/** "1 action late", or "2 actions late". */
export function lateWords(late: number): string {
  return late === 1 ? "1 action late" : `${late} actions late`;
}
