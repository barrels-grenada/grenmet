// A cleaner's own report as the Reports tab shows it. The one place to fill in
// who has the report and the supervisor's answer once `CleanerProblem` carries
// them; until then both are null and the screen leaves them out.

import type {
  CleanerProblem,
  CleanerProblemPropertiesCategoryEnum,
} from "@barrelsgd/api-client";
import type { WorkJobOf } from "@/lib/work-queue";

/** The seven kinds of problem, in the words a cleaner uses. */
export const CATEGORIES: readonly {
  readonly id: CleanerProblemPropertiesCategoryEnum;
  readonly label: string;
}[] = [
  { id: "spill", label: "Spill or mess" },
  { id: "broken_fixture", label: "Something broken" },
  { id: "supplies_empty", label: "Supplies empty" },
  { id: "odour", label: "Bad smell" },
  { id: "pests", label: "Pests" },
  { id: "safety_hazard", label: "Safety hazard" },
  { id: "other", label: "Something else" },
];

export function categoryLabel(
  id: CleanerProblemPropertiesCategoryEnum
): string {
  return CATEGORIES.find((item) => item.id === id)?.label ?? "";
}

/**
 * The words sent with a report. The API refuses an empty `description`, so a
 * report without words says its kind in words. Drop this when the API makes
 * `description` optional.
 */
export function wordsOf(
  category: CleanerProblemPropertiesCategoryEnum,
  written: string
): string {
  return written.trim() || categoryLabel(category);
}

export interface ReportView {
  /** The supervisor's words. */
  readonly answer: string | null;
  readonly areaName: string;
  /** Who has it now, for example "maintenance". */
  readonly handler: string | null;
  readonly id: string;
  readonly kind: string;
  readonly photos: number;
  readonly reportedAt: string;
  readonly sortedAt: string | null;
  readonly state: "waiting" | "sent" | "sorted";
  /** The cleaner's own words; null when only the kind was chosen. */
  readonly words: string | null;
}

function ownWords(
  category: CleanerProblemPropertiesCategoryEnum,
  description: string
): string | null {
  return description === categoryLabel(category) ? null : description;
}

export function reportView(report: CleanerProblem): ReportView {
  return {
    answer: null,
    areaName: report.areaName,
    handler: null,
    id: report.id,
    kind: categoryLabel(report.category),
    photos: report.photos.length,
    reportedAt: report.reportedAt,
    sortedAt: report.resolvedAt,
    state: report.status === "resolved" ? "sorted" : "sent",
    words: ownWords(report.category, report.description),
  };
}

/** Reports still on this phone, so nobody wonders whether theirs was kept. */
export function waitingReports(jobs: readonly WorkJobOf[]): ReportView[] {
  return jobs.flatMap((job) =>
    job.status === "pending" && job.payload.type === "report"
      ? [
          {
            answer: null,
            areaName: job.payload.areaName,
            handler: null,
            id: job.key,
            kind: categoryLabel(job.payload.category),
            photos: 0,
            reportedAt: job.storedAt,
            sortedAt: null,
            state: "waiting" as const,
            words: ownWords(job.payload.category, job.payload.description),
          },
        ]
      : []
  );
}
