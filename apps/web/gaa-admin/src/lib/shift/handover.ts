import type {
  HandoverHeading,
  HandoverItem,
  HandoverLine,
  HandoverPublic,
  WarningPublic,
} from "@barrelsgd/api-client";
import { grenadaClock } from "./clock";
import { SHIFTS } from "./duties";
import { zulu } from "./sent-reports";
import type {
  DutyState,
  DutyStatus,
  Reading,
  ShiftRecords,
  ShiftWindow,
} from "./shift-status";
import { stillOpen } from "./shift-status";

/**
 * What a shift handover says, and what the system fills in. A line states what
 * a record says, with its source and time. Nothing here judges the weather,
 * calls a system healthy or signs for anybody: a person writes that.
 */

export const HEADINGS: readonly {
  /** What a person may add; the system's own lines stand above it. */
  hint: string;
  key: HandoverHeading;
  title: string;
}[] = [
  {
    hint: "Computers, data feeds, displays or links that are down or slow.",
    key: "systems",
    title: "Systems",
  },
  {
    hint: "Weather of the last hours and what you expect next.",
    key: "weather",
    title: "Weather",
  },
  {
    hint: "Decisions that are still pending, and who is waiting for them.",
    key: "warnings",
    title: "Warnings",
  },
  {
    hint: "TAF amendments to watch for, and what pilots or the tower asked.",
    key: "aviation",
    title: "Aviation",
  },
  {
    hint: "Sea state, swell and advisories.",
    key: "marine",
    title: "Marine",
  },
  {
    hint: "Anything about the instruments that is not a fault in the list.",
    key: "equipment",
    title: "Equipment",
  },
  {
    hint: "Calls from the media or agencies that need an answer.",
    key: "contacts",
    title: "Media and agencies",
  },
  {
    hint: "Anything about the work left that is not in the action list.",
    key: "actions",
    title: "Work left",
  },
  { hint: "What does not fit above.", key: "other", title: "Anything else" },
];

/** About a week of shifts. */
export const HANDOVERS_ON_A_PAGE = 21;

const HOUR = 3_600_000;
/** The API's limits on one line. */
const MAX_TEXT = 500;
/** A shift that ended longer ago is handed over no more. */
const RECENT = 12 * HOUR;
/** Two periods of a shift with more than this in common are the same one. */
const SAME_SHIFT = HOUR;

export interface HandoverSources {
  /** Issued here: in force, still to begin, or just ended. */
  aerodromeWarnings: Reading<
    Pick<WarningPublic, "text" | "valid_from" | "valid_to">[]
  >;
  /** The public warnings, as sentences. */
  alerts: Reading<string[]>;
  metar: Reading<{ observedAt: string; raw: string } | null>;
  records: ShiftRecords;
}

const STATES: Record<DutyState, string> = {
  check: "published, then saved again: check it",
  draft: "draft saved, not issued",
  elsewhere: "not recorded here",
  issued: "issued",
  late: "late, not issued",
  "not-started": "not started",
  unknown: "the records could not be read",
};

function stateOf(duty: DutyStatus): string {
  // Known from outside, or by the word of who sent it: the note says which.
  if (duty.note && (duty.type === "taf" || duty.type === "report")) {
    return duty.state === "late"
      ? "late, not seen outside"
      : duty.note.charAt(0).toLowerCase() + duty.note.slice(1);
  }
  if (duty.state === "late" && duty.draftSaved) return "late, draft saved";
  return STATES[duty.state];
}

function dutyLine(
  heading: HandoverHeading,
  duty: DutyStatus,
  at: string
): HandoverLine {
  const desk = duty.type === "taf" ? "TAF desk" : "Forecasts";
  const due = duty.dueBy
    ? `${grenadaClock(duty.at)} to ${grenadaClock(duty.dueBy)}`
    : grenadaClock(duty.at);
  return {
    as_of: at,
    heading,
    source: duty.fromReports ? "Reports sent" : desk,
    text: `${duty.title}, due ${due}: ${stateOf(duty)}`,
  };
}

/** One line for the METARs of the shift, and one for each SPECI. */
function reportLines(
  duties: readonly DutyStatus[],
  at: string
): HandoverLine[] {
  const line = (text: string): HandoverLine => ({
    as_of: at,
    heading: "aviation",
    source: "Reports sent",
    text,
  });
  const reports = duties.filter((duty) => duty.type === "report");
  const isSpeci = (duty: DutyStatus) => duty.title.startsWith("SPECI");
  const metars = reports.filter((duty) => !isSpeci(duty));
  const list = (state: DutyState) =>
    metars
      .filter((duty) => duty.state === state)
      .map(({ at: hour }) => zulu(hour));
  const doubtful = (doubt: DutyStatus["doubt"]) =>
    metars
      .filter((duty) => duty.doubt === doubt)
      .map(({ at: hour }) => zulu(hour));
  const parts = (
    [
      ["Arrived late", doubtful("arrived-late")],
      ["Recorded as sent, but could not be checked", doubtful("unchecked")],
      ["Not seen outside", list("late")],
      ["Recorded as sent, but not seen outside", list("check")],
      ["Could not be checked", list("unknown")],
      ["Not due long enough to tell", list("not-started")],
    ] as const
  ).flatMap(([what, hours]) =>
    hours.length > 0 ? [`${what}: ${hours.join(", ")}`] : []
  );
  const sent = `${list("issued").length} of ${metars.length} METARs known to be sent`;
  return [
    ...(metars.length > 0 ? [line([sent, ...parts].join(". "))] : []),
    ...reports
      .filter(isSpeci)
      .map((duty) => line(`${duty.title}: ${stateOf(duty)}`)),
  ];
}

/** One line for the hours of the register: a list of eight says less. */
function observationLine(
  duties: readonly DutyStatus[],
  at: string
): HandoverLine[] {
  const hours = duties.filter((duty) => duty.type === "observation");
  if (hours.length === 0 || hours.some((duty) => duty.state === "unknown")) {
    return [];
  }
  const open = stillOpen(hours).map((duty) => grenadaClock(duty.at));
  const done = `${hours.length - open.length} of ${hours.length} hourly observations done`;
  return [
    {
      as_of: at,
      heading: "actions",
      source: "Observation register",
      text: open.length > 0 ? `${done}. Open: ${open.join(", ")}` : done,
    },
  ];
}

function headingOf(duty: DutyStatus): HandoverHeading {
  if (duty.type === "taf") return "aviation";
  return duty.id.startsWith("product-marine-forecast") ? "marine" : "weather";
}

/** What could not be read, so that a missing line is not taken for "nothing". */
function unread(sources: HandoverSources): HandoverLine[] {
  const readings: [HandoverHeading, Reading<unknown>][] = [
    ["weather", sources.records.products],
    ["weather", sources.metar],
    ["warnings", sources.alerts],
    ["aviation", sources.aerodromeWarnings],
    ["aviation", sources.records.reports],
    ["actions", sources.records.observations],
  ];
  return readings.flatMap(([heading, reading]) =>
    reading.ok
      ? []
      : [{ heading, source: "Not filled in", text: reading.message }]
  );
}

/** Every line that the system fills in for one shift, in the order it is read. */
export function handoverLines(
  duties: readonly DutyStatus[],
  sources: HandoverSources,
  now: Date
): HandoverLine[] {
  const { aerodromeWarnings, alerts, metar } = sources;
  const at = now.toISOString();
  const lines: HandoverLine[] = [];
  if (metar.ok) {
    lines.push({
      as_of: metar.data?.observedAt ?? at,
      heading: "weather",
      source: "Latest METAR in the register",
      text: metar.data?.raw ?? "No accepted METAR found in the register",
    });
  }
  if (alerts.ok) {
    const texts =
      alerts.data.length > 0 ? alerts.data : ["No public warning in effect"];
    lines.push(
      ...texts.map(
        (text): HandoverLine => ({
          as_of: at,
          heading: "warnings",
          source: "Public warnings",
          text,
        })
      )
    );
  }
  if (aerodromeWarnings.ok) {
    const open = aerodromeWarnings.data.filter(
      (warning) => Date.parse(warning.valid_to) > now.getTime()
    );
    const texts = open.map((warning) =>
      Date.parse(warning.valid_from) > now.getTime()
        ? `Starts at ${grenadaClock(new Date(warning.valid_from))}: ${warning.text}`
        : `In force: ${warning.text}`
    );
    // Not "none in force": one can be issued outside this system.
    if (texts.length === 0) texts.push("No aerodrome warning recorded here");
    lines.push(
      ...texts.map(
        (text): HandoverLine => ({
          as_of: at,
          heading: "aviation",
          source: "Aviation warnings",
          text,
        })
      )
    );
  }
  for (const duty of duties) {
    // An unreadable source has one line of its own below.
    if (duty.type === "observation" || duty.type === "report") continue;
    if (duty.state === "unknown") continue;
    lines.push(dutyLine(headingOf(duty), duty, at));
  }
  // While TAFs are issued elsewhere, a refusal is normal and each TAF says so.
  if (duties.some((duty) => duty.type === "taf" && duty.state === "unknown")) {
    lines.push({
      heading: "aviation",
      source: "Not filled in",
      text: "The TAFs could not be read.",
    });
  }
  lines.push(
    ...reportLines(duties, at),
    ...observationLine(duties, at),
    ...unread(sources)
  );
  return lines.map((line) => ({
    ...line,
    text: line.text.slice(0, MAX_TEXT),
  }));
}

/** The code of a shift in the roster's shift list. */
export function shiftCode(shift: ShiftWindow): string {
  return SHIFTS.find(({ key }) => key === shift.key)?.code ?? shift.key;
}

/** During rollout an older API can omit the list. */
export function correctionsOf(handover: HandoverPublic) {
  return handover.corrections ?? [];
}

/** The handovers that stand: the corrected ones are kept, but no longer count. */
export function standing(rows: readonly HandoverPublic[]): HandoverPublic[] {
  return rows.filter((row) => row.corrected_by_id === null);
}

/**
 * The shifts that still need a handover, the one that ends nearest to now on
 * top: while two overlap, the outgoing one hands over. A shift before the last
 * one handed over stays without: its news would come after what followed it.
 * A shift whose start the roster moved since is still the one handed over.
 */
export function shiftsToHandOver(
  shifts: readonly ShiftWindow[],
  rows: readonly HandoverPublic[],
  now: Date
): ShiftWindow[] {
  const handedOver = (shift: ShiftWindow) =>
    standing(rows).some(
      (row) =>
        row.shift_code === shiftCode(shift) &&
        Date.parse(row.period_from) < shift.end.getTime() - SAME_SHIFT &&
        Date.parse(row.period_to) > shift.start.getTime() + SAME_SHIFT
    );
  const last = Math.max(
    ...standing(rows).map((row) => Date.parse(row.period_from))
  );
  return shifts
    .filter(
      (shift) =>
        shift.start.getTime() > last &&
        !handedOver(shift) &&
        now.getTime() - shift.end.getTime() < RECENT
    )
    .sort(
      (a, b) =>
        Math.abs(a.end.getTime() - now.getTime()) -
        Math.abs(b.end.getTime() - now.getTime())
    );
}

/** The faults and actions that the next handover has to answer for. */
export function carriedItems(
  previous: HandoverPublic | null,
  correction: boolean
): HandoverItem[] {
  if (!previous) return [];
  return correction
    ? previous.items
    : previous.items.filter((item) => item.state === "open");
}
