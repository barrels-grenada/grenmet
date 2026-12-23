// A cleaner's own report as the Reports tab shows it: where it is now, who has
// it and what the supervisor answered.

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

export interface ReportView {
  /** The supervisor's words. */
  readonly answer: string | null;
  readonly areaName: string;
  readonly handledSince: string | null;
  /** Who has it now. */
  readonly handler: string | null;
  readonly id: string;
  readonly kind: string;
  readonly photos: number;
  readonly reportedAt: string;
  readonly sortedAt: string | null;
  readonly sortedBy: string | null;
  readonly state: "waiting" | "sent" | "sorted";
  /** The cleaner's own words; null when only the kind was chosen. */
  readonly words: string | null;
}

/** The server says that it was taken on, but not always by whom. */
function handlerOf(report: CleanerProblem): string | null {
  return report.handledBy || (report.handledSince ? "your supervisor" : null);
}

export function reportView(report: CleanerProblem): ReportView {
  return {
    answer: report.resolutionNote || null,
    areaName: report.areaName,
    handledSince: report.handledSince ?? null,
    handler: handlerOf(report),
    id: report.id,
    kind: categoryLabel(report.category),
    photos: report.photos.length,
    // One that waited for signal shows when it was made, not when it arrived.
    reportedAt: report.scannedAt ?? report.reportedAt,
    sortedAt: report.resolvedAt,
    sortedBy: report.resolvedBy || null,
    state: report.status === "resolved" ? "sorted" : "sent",
    words: report.description || null,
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
            handledSince: null,
            handler: null,
            id: job.key,
            kind: categoryLabel(job.payload.category),
            photos: 0,
            reportedAt: job.payload.scannedAt ?? job.storedAt,
            sortedAt: null,
            sortedBy: null,
            state: "waiting" as const,
            words: job.payload.description || null,
          },
        ]
      : []
  );
}
