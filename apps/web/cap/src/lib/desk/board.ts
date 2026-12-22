import type { CapAlertPublic, CapLifecycleState } from "@barrelsgd/api-client";
import type { WarningLevel } from "@barrelsgd/gms/warning-levels";
import {
  severityLevel,
  WARNING_LEVEL_COLOUR_NAME,
  WARNING_LEVEL_LABEL,
} from "@barrelsgd/gms/warning-levels";
import type { BoardSection } from "./board-filter";

/** How many ended warnings the board keeps in its last column. */
export const ENDED_LIMIT = 10;

/** One board column: the API stages it reads and the line under its title. */
export interface BoardStage {
  readonly empty: string;
  readonly hint: string;
  /** Stages read from the API; the first is the column's own key. */
  readonly reads: readonly CapLifecycleState[];
  readonly title: string;
}

export const BOARD_STAGES: readonly BoardStage[] = [
  {
    empty: "No drafts.",
    hint: "Visible to everyone on the desk",
    reads: ["DRAFT"],
    title: "Drafts",
  },
  {
    empty: "Nothing is waiting for approval.",
    hint: "Approved by anyone with the approve key, the author included",
    reads: ["SUBMITTED"],
    title: "Awaiting approval",
  },
  {
    empty: "Nothing approved and waiting.",
    hint: "Approved, not yet published",
    reads: ["APPROVED"],
    title: "Approved",
  },
  {
    empty: "No published alerts are in force.",
    hint: "Published; public feeds carry Actual, Public alerts",
    reads: ["PUBLISHED"],
    title: "In effect",
  },
  {
    empty: "Nothing has ended recently.",
    hint: `Expired or cancelled, latest ${ENDED_LIMIT}`,
    reads: ["EXPIRED", "CANCELLED"],
    title: "Ended",
  },
];

/** When the warning ended: expiry stamp first, then the last change. */
function endedAt(alert: CapAlertPublic): number {
  const stamp = alert.expired_at ?? alert.updated_at;
  const time = Date.parse(stamp);
  return Number.isNaN(time) ? 0 : time;
}

/** Expired and cancelled alerts together, newest first, capped. */
export function endedAlerts(
  lists: readonly (readonly CapAlertPublic[])[]
): CapAlertPublic[] {
  return lists
    .flat()
    .sort((a, b) => endedAt(b) - endedAt(a))
    .slice(0, ENDED_LIMIT);
}

/**
 * Board sections from the lists read for each stage, in the order of
 * `BOARD_STAGES`. A stage's key is the first state it reads.
 */
export function boardSections(
  lists: readonly (readonly (readonly CapAlertPublic[])[])[]
): BoardSection[] {
  return BOARD_STAGES.map((stage, index) => {
    const reads = lists[index] ?? [];
    const alerts =
      stage.reads.length > 1 ? endedAlerts(reads) : [...(reads[0] ?? [])];
    return {
      alerts,
      empty: stage.empty,
      hint: stage.hint,
      state: stage.reads[0] as CapLifecycleState,
      title: stage.title,
    };
  });
}

export interface CardSeverity {
  readonly level: WarningLevel;
  /** Words first: "Orange · Be prepared", or "Severity not stated". */
  readonly words: string;
}

/** The issued colour and its words for a card; never a colour without words. */
export function cardSeverity(alert: CapAlertPublic): CardSeverity {
  return severityWords(alert.info?.[0]?.severity);
}

/** The colour and words for one CAP severity (one part of a warning). */
export function severityWords(severity: string | undefined): CardSeverity {
  const level = severityLevel(
    severity === "Extreme" ||
      severity === "Severe" ||
      severity === "Moderate" ||
      severity === "Minor"
      ? severity
      : "Unknown"
  );
  const colour = WARNING_LEVEL_COLOUR_NAME[level];
  const label = WARNING_LEVEL_LABEL[level];
  return { level, words: colour ? `${colour} · ${label}` : label };
}

export type ChannelTone = "bad" | "neutral" | "ok";

export interface ChannelChip {
  readonly label: string;
  readonly tone: ChannelTone;
}

type Records = readonly Readonly<Record<string, unknown>>[] | undefined;

/**
 * Outbound channel chips from `GET /cap/integrations`: each webhook's saved
 * status, then how many of the recent delivery jobs failed. These are
 * configuration and job results, never proof that anyone received a warning,
 * so the wording says "enabled", "disabled" and "jobs failed", not "delivered".
 */
export function channelChips(response: {
  readonly job_events?: Records;
  readonly webhooks?: Records;
}): ChannelChip[] {
  const chips: ChannelChip[] = [];
  for (const hook of response.webhooks ?? []) {
    const name = typeof hook.name === "string" ? hook.name : "Webhook";
    const status = String(hook.status ?? "");
    if (status === "ACTIVE") {
      chips.push({ label: `Webhook ${name}: enabled`, tone: "ok" });
    } else if (status === "FAILED") {
      chips.push({ label: `Webhook ${name}: failed`, tone: "bad" });
    } else {
      chips.push({ label: `Webhook ${name}: disabled`, tone: "neutral" });
    }
  }
  const jobs = response.job_events ?? [];
  const failed = jobs.filter((job) => job.status === "FAILED").length;
  if (jobs.length > 0) {
    chips.push(
      failed > 0
        ? {
            label: `Delivery jobs: ${failed} of the last ${jobs.length} failed`,
            tone: "bad",
          }
        : {
            label: `Delivery jobs: none of the last ${jobs.length} failed`,
            tone: "ok",
          }
    );
  }
  return chips;
}
