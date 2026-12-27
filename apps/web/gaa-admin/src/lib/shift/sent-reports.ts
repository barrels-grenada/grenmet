import type {
  ReportChannel,
  ReportKind,
  SentReportPublic,
  ShiftReportsPage,
} from "@barrelsgd/api-client";
import { grenadaClock } from "./clock";
import { REPORT_ARRIVES_MINUTES, REPORT_GRACE_MINUTES } from "./duties";

const MINUTE = 60_000;
/** An amended or a corrected report. */
const CHANGED = /^(?:(?:METAR|SPECI|TAF) )?(?:AMD|COR) /u;
/** The next TAF is valid six hours later, and goes out up to three hours before. */
const TAF_SPACING = 3 * 60 * MINUTE;
const LISTED = 24 * 60 * MINUTE;
/** Two rounds of the job that asks the public site. */
const LOOKED_EVERY = 20 * MINUTE;

/** Whether a METAR, SPECI or TAF left the office, and how that is known. */
export interface Sending {
  /** What an "issued" one still leaves to say. */
  doubt?: "arrived-late" | "unchecked";
  note?: string;
  /** The states of a duty that can be told of a report. */
  state: "check" | "issued" | "late" | "not-started" | "unknown";
}

const clock = (at: string) => grenadaClock(new Date(at));

/** "18Z", or "1823Z" for a report between the hours. */
export function zulu(at: Date): string {
  const [hour, minute] = at.toISOString().slice(11, 16).split(":");
  return minute === "00" ? `${hour}Z` : `${hour}${minute}Z`;
}

/** The entry that counts for a report and channel: the one nobody corrected. */
export function newestEntry(
  sent: readonly SentReportPublic[],
  kind: ReportKind,
  forAt: Date,
  channel: ReportChannel
): SentReportPublic | null {
  const corrected = new Set(sent.map((entry) => entry.replaces_id));
  return (
    sent.find(
      (entry) =>
        entry.kind === kind &&
        entry.channel === channel &&
        Date.parse(entry.for_at) === forAt.getTime() &&
        !corrected.has(entry.id)
    ) ?? null
  );
}

/** Whether the public site was asked between two moments, and answered. */
function lookedAt(
  kind: ReportKind,
  reports: ShiftReportsPage,
  from: number,
  gone: number
): boolean {
  const answered =
    kind === "TAF" ? reports.taf_answered : reports.metar_answered;
  return answered.some(
    ({ first, last }) => Date.parse(last) >= from && Date.parse(first) < gone
  );
}

/**
 * Where one report stands. Seen outside is proof; an entry of staff is their
 * word. "Late" needs an answer of the public site from after the time allowed:
 * when it was silent, nobody can tell.
 */
export function sendingOf(
  kind: ReportKind,
  forAt: Date,
  due: Date,
  reports: ShiftReportsPage,
  now: Date
): Sending {
  const lateFrom = due.getTime() + REPORT_GRACE_MINUTES[kind] * MINUTE;
  // The site shows only the newest TAF, so the next one takes its place. METARs and
  // SPECIs stay listed for a day.
  const gone = forAt.getTime() + (kind === "TAF" ? TAF_SPACING : LISTED);
  const versions = reports.found.filter(
    (report) =>
      report.kind === kind && Date.parse(report.for_at) === forAt.getTime()
  );
  const [found] = versions;
  // A corrected one that can be read settles it.
  const broken = versions.at(-1)?.unreadable;
  if (found && broken) {
    return {
      note: `Arrived, but others cannot read "${broken}"`,
      state: "check",
    };
  }
  if (found && CHANGED.test(found.text)) {
    // The first one came and went unseen, so its time is not known.
    return {
      note: `Changed version seen outside, ${clock(found.received_at ?? found.found_at)}`,
      state: "issued",
    };
  }
  if (found) {
    if (!found.received_at) {
      return { note: `Seen outside ${clock(found.found_at)}`, state: "issued" };
    }
    if (kind !== "SPECI" && Date.parse(found.received_at) >= lateFrom) {
      return {
        doubt: "arrived-late",
        note: `Arrived late, ${clock(found.received_at)}`,
        state: "issued",
      };
    }
    return { note: `Arrived ${clock(found.received_at)}`, state: "issued" };
  }
  // Air traffic control has it then, but the world may not.
  const sentAt = (["edis", "other"] as const)
    .map((channel) => newestEntry(reports.sent, kind, forAt, channel)?.sent_at)
    .find(Boolean);
  if (sentAt) {
    const sent = `Sent ${clock(sentAt)}`;
    const overdue = Date.parse(sentAt) + REPORT_ARRIVES_MINUTES * MINUTE;
    if (lookedAt(kind, reports, overdue, gone)) {
      return { note: `${sent}, not seen outside`, state: "check" };
    }
    return now.getTime() < overdue + LOOKED_EVERY
      ? { note: sent, state: "issued" }
      : {
          doubt: "unchecked",
          note: `${sent}, could not be checked`,
          state: "issued",
        };
  }
  if (lookedAt(kind, reports, lateFrom, gone)) {
    return { note: "Not seen outside", state: "late" };
  }
  return { state: now.getTime() < lateFrom ? "not-started" : "unknown" };
}

/** Whether a report was seen outside or recorded as sent, also when somebody must look at it. */
export function isOut(...report: Parameters<typeof sendingOf>): boolean {
  const { state } = sendingOf(...report);
  return state === "issued" || state === "check";
}

/** The SPECIs seen outside or recorded as sent after `from`, until `end`, oldest first. */
export function specisBetween(
  reports: ShiftReportsPage,
  from: Date,
  end: Date
): Date[] {
  const corrected = new Set(reports.sent.map((entry) => entry.replaces_id));
  // One that was taken back may never have existed: its time was typed wrong.
  const sent = reports.sent.filter(
    (entry) => entry.sent_at && !corrected.has(entry.id)
  );
  const times = [...reports.found, ...sent]
    .filter((report) => report.kind === "SPECI")
    .map((report) => Date.parse(report.for_at))
    .filter((at) => from.getTime() < at && at <= end.getTime());
  return [...new Set(times)].sort((a, b) => a - b).map((at) => new Date(at));
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/u;

/** The last time the clock in Grenada showed "HH:MM"; null when it is no time. */
export function lastTime(value: string, now: Date): Date | null {
  const [, hour, minute] = CLOCK.exec(value) ?? [];
  if (!(hour && minute)) return null;
  const at = new Date(now);
  // Grenada is UTC-4 all year.
  at.setUTCHours(Number(hour) + 4, Number(minute), 0, 0);
  // A clock that runs a little ahead is still today.
  while (at.getTime() > now.getTime() + 5 * MINUTE) {
    at.setUTCDate(at.getUTCDate() - 1);
  }
  while (now.getTime() - at.getTime() >= 24 * 60 * MINUTE) {
    at.setUTCDate(at.getUTCDate() + 1);
  }
  return at;
}
