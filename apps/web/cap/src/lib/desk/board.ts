import type {
  CapAlertPublic,
  CapInfoPublic,
  CapLifecycleState,
} from "@barrelsgd/api-client";
import type { WarningLevel } from "@barrelsgd/gms/warning-levels";
import {
  WARNING_LEVEL_COLOUR_NAME,
  WARNING_LEVEL_LABEL,
} from "@barrelsgd/gms/warning-levels";
import {
  hasStarted,
  hasEnded as partHasEnded,
  partLevel,
  partToTell,
} from "@barrelsgd/gms/warning-parts";
import type { BoardSection, CardMark } from "./board-filter";
import { grenadaTime } from "./board-time";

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
 * The Cancel message that withdrew this warning, if it was loaded. A Cancel also names
 * the earlier messages of the warning; those were replaced, not cancelled.
 */
function cancelOf(
  alert: CapAlertPublic,
  cancels: readonly CapAlertPublic[]
): CapAlertPublic | undefined {
  if (alert.lifecycle_state !== "CANCELLED") return undefined;
  return cancels.find((message) =>
    (message.references ?? []).some(
      (reference) => reference.identifier === alert.identifier
    )
  );
}

/** Every information block states an end time, and all of them have passed. */
function pastItsEnd(alert: CapAlertPublic, now: number): boolean {
  const blocks = alert.info ?? [];
  return (
    blocks.length > 0 &&
    blocks.every(
      (info) => Boolean(info.expires) && Date.parse(info.expires ?? "") <= now
    )
  );
}

/** An unpublished stage: warnings past their end time are marked and go last. */
function unpublished(alerts: readonly CapAlertPublic[], now: number) {
  const marks: Record<string, CardMark> = {};
  for (const alert of alerts) {
    if (pastItsEnd(alert, now)) marks[alert.id] = { expired: true };
  }
  return {
    alerts: [...alerts].sort(
      (a, b) => Number(a.id in marks) - Number(b.id in marks)
    ),
    marks,
  };
}

function hasEnded(alert: CapAlertPublic): boolean {
  return (
    alert.lifecycle_state === "EXPIRED" || alert.lifecycle_state === "CANCELLED"
  );
}

/** The list, plus the extra alerts it does not hold yet. */
function withMissing(
  list: readonly CapAlertPublic[],
  extra: readonly CapAlertPublic[]
): CapAlertPublic[] {
  const held = new Set(list.map((alert) => alert.id));
  return [...list, ...extra.filter((alert) => !held.has(alert.id))];
}

/**
 * The Ended stage. A Cancel message is shown on the warning it cancels; one
 * that matches no ended warning is listed here by itself, so it is not lost.
 * Whatever waits for its review has its own card, outside the cap, also when it
 * is older than the lists read for the stages. A Cancel message that is approved
 * but not published has withdrawn nothing yet: it stays under Approved.
 */
function ended(
  lists: readonly (readonly CapAlertPublic[])[],
  published: readonly CapAlertPublic[],
  pending: readonly CapAlertPublic[]
) {
  const cancels = withMissing(
    published,
    pending.filter(
      (alert) =>
        alert.msg_type === "Cancel" && alert.lifecycle_state === "PUBLISHED"
    )
  );
  const warnings = withMissing(lists.flat(), pending.filter(hasEnded));
  const matched = new Set(
    warnings.map((alert) => cancelOf(alert, cancels)?.id)
  );
  const lone = cancels.filter((message) => !matched.has(message.id));
  const marks: Record<string, CardMark> = {};
  for (const message of lone) marks[message.id] = { loneCancel: true };
  const alerts = endedAlerts([warnings, lone]);
  for (const alert of alerts) {
    const message = cancelOf(alert, cancels);
    if (message) {
      marks[alert.id] = {
        cancelled: { at: message.sent, messageId: message.id },
      };
    }
  }
  for (const message of cancels) {
    if (message.review_pending && matched.has(message.id)) {
      marks[message.id] = { awaitingReview: true };
    }
  }
  for (const alert of [...cancels, ...warnings]) {
    if (alert.review_pending && !alerts.includes(alert)) alerts.push(alert);
  }
  return { alerts, marks };
}

/** The warnings in force as the API lists them, with how many there are. */
export interface InForce {
  readonly count: number;
  readonly data: readonly CapAlertPublic[];
  /** The page size that was answered with. */
  readonly size: number;
}

/**
 * When the next part starts, of a warning with no part in effect; else undefined. An
 * All Clear warns of nothing, so it counts only when it is all that is left.
 */
function nextStart(alert: CapAlertPublic, now: Date): string | undefined {
  const open = (alert.info ?? []).filter((part) => !partHasEnded(part, now));
  const warns = open.filter((part) => partLevel(part) !== "all-clear");
  const left = warns.length > 0 ? warns : open;
  if (left.some((part) => hasStarted(part, now))) return undefined;
  return left
    .flatMap((part) => part.effective ?? [])
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
}

/**
 * The In effect stage. It says so when not every warning in force was loaded, and
 * marks a published warning that is still to start.
 */
function inEffect(loaded: InForce, empty: string, now: number) {
  const alerts = loaded.data.filter((alert) => alert.msg_type !== "Cancel");
  const marks: Record<string, CardMark> = {};
  for (const alert of alerts) {
    const startsAt = nextStart(alert, new Date(now));
    if (startsAt) marks[alert.id] = { startsAt };
  }
  const cut = loaded.count > loaded.data.length;
  // A full page may hide more, also from an API that ignores exclude_cancel.
  const full = loaded.data.length >= loaded.size;
  return {
    alerts,
    empty: cut || full ? "Not every published alert could be loaded." : empty,
    marks,
    note: cut
      ? `Showing ${alerts.length} of ${loaded.count} published alerts in force.`
      : undefined,
  };
}

/**
 * Board sections from the lists read for each stage, in the order of
 * `BOARD_STAGES`. A stage's key is the first state it reads. A Cancel message
 * is born published but is never a warning in effect. `inForce` fills the In
 * effect stage; without it the published list read for the stage does.
 * `pending` are the alerts awaiting review, however old.
 */
export function boardSections(
  lists: readonly (readonly (readonly CapAlertPublic[])[])[],
  now: number,
  inForce?: InForce,
  pending: readonly CapAlertPublic[] = []
): BoardSection[] {
  const cancels = BOARD_STAGES.flatMap((stage, index) =>
    stage.reads[0] === "PUBLISHED"
      ? (lists[index]?.[0] ?? []).filter((alert) => alert.msg_type === "Cancel")
      : []
  );
  return BOARD_STAGES.map((stage, index) => {
    const reads = lists[index] ?? [];
    const first = reads[0] ?? [];
    let shown: Pick<BoardSection, "alerts" | "marks" | "note"> & {
      empty?: string;
    };
    if (stage.reads.length > 1) {
      shown = ended(reads, cancels, pending);
    } else if (stage.reads[0] === "PUBLISHED") {
      shown = inEffect(
        inForce ?? { count: 0, data: first, size: Number.POSITIVE_INFINITY },
        stage.empty,
        now
      );
    } else {
      // One that waits for its review keeps its card, however many are newer.
      const waiting = pending.filter(
        (alert) =>
          stage.reads[0] === "APPROVED" && alert.lifecycle_state === "APPROVED"
      );
      shown = unpublished(withMissing(first, waiting), now);
    }
    return {
      empty: stage.empty,
      ...shown,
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

/**
 * The issued colour and its words for a card; never a colour without words. The card
 * carries the headline of the first part. When that one is an All Clear, the card also
 * says that another part still warns: one that is not over, as the public pages tell it.
 */
export function cardSeverity(
  alert: CapAlertPublic,
  now = new Date()
): CardSeverity {
  const parts = alert.info ?? [];
  const first = levelWords(parts[0]);
  if (first.level !== "all-clear") return first;
  const warns = partToTell(
    parts.filter((part) => !partHasEnded(part, now)),
    now
  );
  if (!warns || partLevel(warns) === "all-clear") return first;
  const { level, words } = levelWords(warns);
  return { level, words: `${first.words}; another part: ${words}` };
}

/** The colour and words for one part of a warning, as the public pages name it. */
export function levelWords(
  part: Pick<CapInfoPublic, "response_types" | "severity"> | undefined
): CardSeverity {
  const level = partLevel(part ?? {});
  const colour = WARNING_LEVEL_COLOUR_NAME[level];
  const label = WARNING_LEVEL_LABEL[level];
  return { level, words: colour ? `${colour} · ${label}` : label };
}

export type ChannelTone = "bad" | "neutral" | "ok";

export interface ChannelChip {
  /** Where to look when something needs a look. */
  readonly href?: string;
  readonly label: string;
  readonly tone: ChannelTone;
}

type Records = readonly Readonly<Record<string, unknown>>[] | undefined;

/** A failure older than this is history, not a present problem. */
const PRESENT_PROBLEM_MS = 7 * 24 * 60 * 60 * 1000;
const ZONE_SUFFIX = /(?:z|[+-]\d{2}:?\d{2})$/iu;
const DAY = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeZone: "America/Grenada",
});
const JOB_CHANNEL: Readonly<Record<string, string>> = {
  "publish.email": "Email",
  "publish.last_known_good": "Last known good copy",
  "publish.pdf": "PDF",
  "publish.push": "Browser push",
  "publish.social_image": "Social image",
  "publish.static_map": "Map image",
  "publish.webhooks": "Webhooks",
  "publish.wis2box": "WIS2",
};

/** The API's job times are UTC and may carry no offset. Null when unreadable. */
function utcTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(ZONE_SUFFIX.test(value) ? value : `${value}Z`);
  return Number.isNaN(time) ? null : time;
}

function failedJobsChip(jobs: NonNullable<Records>, now: number): ChannelChip {
  const failed = jobs.filter((job) => job.status === "FAILED");
  if (failed.length === 0) {
    return {
      label: `Delivery jobs: none of the last ${jobs.length} failed`,
      tone: "ok",
    };
  }
  const newest = failed
    .map((job) => ({ at: utcTime(job.updated_at ?? job.created_at), job }))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  const since = jobs
    .map((job) => utcTime(job.created_at))
    .filter((time): time is number => time !== null);
  const parts = [
    `Delivery jobs: ${failed.length} of the last ${jobs.length} failed`,
  ];
  if (since.length > 0) {
    parts[0] += `, jobs since ${DAY.format(Math.min(...since))}`;
  }
  const at = newest?.at ?? null;
  if (at !== null) {
    const kind = String(newest?.job.kind ?? "");
    parts.push(
      `Newest failure: ${JOB_CHANNEL[kind] ?? kind}, ${grenadaTime(new Date(at).toISOString())}`
    );
  }
  const alertId = newest?.job.alert_id;
  return {
    // The alert's page holds its delivery by channel.
    href:
      typeof alertId === "string" && alertId
        ? `/desk/alerts/${alertId}`
        : "/desk/integrations",
    label: parts.join(". "),
    tone: at !== null && now - at > PRESENT_PROBLEM_MS ? "neutral" : "bad",
  };
}

/**
 * Outbound channel chips from `GET /cap/integrations`: each webhook's saved
 * status, then how many of the recent delivery jobs failed. These are
 * configuration and job results, never proof that anyone received a warning,
 * so the wording says "enabled", "disabled" and "jobs failed", not "delivered".
 */
export function channelChips(
  response: {
    readonly job_events?: Records;
    readonly webhooks?: Records;
  },
  now: number
): ChannelChip[] {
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
  if (jobs.length > 0) chips.push(failedJobsChip(jobs, now));
  return chips;
}
