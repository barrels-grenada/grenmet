"use client";

import type {
  RegisterObservationRead,
  StationSettings as StationSettingsRead,
  SynopValidationIssue,
} from "@barrelsgd/api-client";
import {
  eregisterAcceptRegisterObservation,
  eregisterCorrectRegisterObservation,
  eregisterCreateRegisterObservation,
  eregisterGetStationSettings,
  eregisterListRegisterObservations,
  eregisterPutStationSending,
  eregisterPutStationSettings,
  eregisterValidateSynopObservation,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { isOffline } from "@barrelsgd/ui/lib/not-sent";
import { onlineManager } from "@tanstack/react-query";
import Link from "next/link";
import type { FormEvent, SetStateAction } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { PAGE_ACCOUNT_STATUS } from "@/lib/page-account";
import {
  checkIfRefused,
  useAccountChange,
  useAccountClient,
} from "@/lib/page-account-client";
import { useEregisterCan, useRegisterAccess } from "./eregister-access";
import type { StationSettings } from "./eregister-derived";
import { withDerived } from "./eregister-derived";
import { holdsValues, sameBody } from "./eregister-held";
import { REGISTER_KEYS, REGISTER_SECTIONS } from "./eregister-layout";
import { metarFromCoded } from "./eregister-metar";
import { observerInitials } from "./eregister-observer";
import { QcQueue } from "./eregister-qc";
import { isSynopRefusal } from "./eregister-refusal";
import type {
  LiveState,
  ReportKind,
  ReportList,
  ReportRow,
} from "./eregister-reports";
import { LatestReports, latestEntry } from "./eregister-reports";
import {
  describeSends,
  failedReason,
  partialEmail,
  useObservationSends,
} from "./eregister-send";
import type { SendingResult, SendingState } from "./eregister-sending-switch";
import { SendingSwitchCard, toSendingState } from "./eregister-sending-switch";
import type { SettingsSaveResult } from "./eregister-station-settings";
import { observationTime } from "./eregister-time";
import type { TypedEntry } from "./eregister-typed";
import { KEPT_HOURS, useTypedEntry } from "./eregister-typed";
import { TypedOffers } from "./eregister-typed-offers";
import {
  PendingSettingsNote,
  RegisterTable,
  SectionCard,
  TimeMarks,
} from "./eregister-ui";
import type {
  ApprovalController,
  SaveStatus,
  ValidationIssue,
} from "./eregister-workbook";
import { ERegisterWorkbook, NOT_TAKEN } from "./eregister-workbook";

// Modernised Meteorological Observations eRegister (station 78958, MBIA).
// The register is backed by the dedicated FastAPI eRegister database. Until a
// live read succeeds the page shows loading, empty or error states; it never
// shows sample observations as if they were recorded.

export const STATION = {
  name: "Maurice Bishop International Airport",
  number: "78958",
  icao: "TGPY",
  position: "12.0°N · 61.47°W",
};

function toSettings(read: StationSettingsRead): StationSettings {
  return {
    qfeOffsetHpa: read.qfe_offset_hpa ?? null,
    qnhOffsetHpa: read.qnh_offset_hpa ?? null,
    seaLevelOffsetHpa: read.sea_level_offset_hpa ?? null,
    totalCorrectionHpa: read.total_correction_hpa ?? null,
  };
}

interface SaveResult {
  data?: RegisterObservationRead;
  error?: unknown;
  response?: Response;
}

type SaveAction = "draft" | "approve";

interface Replacement {
  action: SaveAction;
  holder: RegisterObservationRead;
}

/** What the register holds for the hour, and so what a save may do. */
type HourCheck =
  | { kind: "free" }
  | { kind: "replace"; holder: RegisterObservationRead; unchanged: boolean }
  | { kind: "stop"; outcome: SaveOutcome };

type SaveOutcome =
  | { kind: "saved"; record: RegisterObservationRead }
  | { kind: "approved"; id: string }
  | { kind: "confirm"; holder: RegisterObservationRead }
  | { kind: "review" }
  | { kind: "rejected" }
  | null;

// The form is locked while it asks the register or runs the checks. Without an answer
// in this time it says so and can be used again.
const ANSWER_LIMIT_MS = 10_000;

/** One offer as it was last typed in. */
const offerKey = (offer: TypedEntry) => `${offer.id} ${offer.lastTyped}`;

// An older hour can be missing from the 24 most recent observations. An answer that
// cannot be read throws: "nobody" would let a save write over an entry.
async function hourHolder(observedAt: string, archived = false) {
  const result = await eregisterListRegisterObservations({
    query: {
      kind: "SYNOP",
      station_id: STATION.number,
      observed_at: observedAt,
      state: archived ? "historical" : "draft,qc_pending,accepted",
      limit: 1,
    },
    signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    throwOnError: false,
  });
  checkIfRefused(result.response);
  if (!result.data) throw new Error("The register did not say who holds it");
  return result.data.observations.find((item) =>
    archived ? item.state === "historical" : holdsHour(item)
  );
}

/** An approval builds the BUFR message and sets `qc_at`. A rejection and a reopen set
 * `qc_at` too, and a save that could not read the station's amounts stores a record
 * without a message, so it takes both. */
function wasApproved(item: RegisterObservationRead): boolean {
  return Boolean(item.qc_at) && typeof item.bufr?.base64 === "string";
}

function holdsHour(item: RegisterObservationRead): boolean {
  return (
    item.state === "draft" ||
    item.state === "qc_pending" ||
    item.state === "accepted"
  );
}

/** The entry that holds this hour in a list. */
function holderAt(items: RegisterObservationRead[], hour: Date) {
  return items.find(
    (item) => holdsHour(item) && Date.parse(item.observed_at) === hour.getTime()
  );
}

function holdsTyped(
  holder: RegisterObservationRead | undefined,
  { values }: TypedEntry,
  settings: StationSettings | null
): boolean {
  return holder !== undefined && holdsValues(holder.body, values, settings);
}

/** The date and hour of an observation as the form shows them. */
function hourText(at: Date): string {
  return at.toISOString().slice(0, 16);
}

/** The register lists the newest hour first, then the newest entry of that hour. */
function newestFirst(items: RegisterObservationRead[]) {
  return [...items].sort(
    (a, b) =>
      Date.parse(b.observed_at) - Date.parse(a.observed_at) ||
      Date.parse(b.created_at) - Date.parse(a.created_at)
  );
}

/** The list with this entry as it is now, added when the list did not have it. */
function withEntry(
  items: RegisterObservationRead[],
  entry: RegisterObservationRead
) {
  return items.some((item) => item.id === entry.id)
    ? items.map((item) => (item.id === entry.id ? entry : item))
    : newestFirst([entry, ...items]);
}

function sameEntry(a: RegisterObservationRead, b: RegisterObservationRead) {
  return a.id === b.id && a.updated_at === b.updated_at && a.state === b.state;
}

/** An accept call that did not answer clearly: the observation and the values it was made for. */
interface PendingApproval {
  /** The values as the register gave them back when they were saved. */
  body: RegisterObservationRead["body"];
  id: string;
  iso: string;
  key: string;
}

/** What the register says about a pending approval after asking it. */
type Settled =
  | { kind: "approved"; id: string }
  | { kind: "held"; state: string }
  /** Another tab or a colleague saved other values in this entry since. */
  | { kind: "changed"; approved: boolean }
  | { kind: "unknown" };

const EMAIL_NEEDS_APPROVAL =
  "Email needs an accepted observation. Save and approve it first.";
const EARLIER_APPROVED_MESSAGE =
  "The earlier values were approved. Your changes are not saved: save and approve again to approve them.";

function changedMessage(approved: boolean): string {
  return approved
    ? "Your values are not approved: a colleague or another tab changed the entry after you saved it, and those values were approved. Look at the observation list, then try again."
    : "Not approved: the entry was changed after you saved it. Look at the observation list, then try again.";
}

function heldMessage(state: string): string {
  // It can have been approved before that: the register no longer says so.
  if (state === "superseded") {
    return "Another entry replaced yours after you saved it. Look at the observation list, then try again.";
  }
  return state === "draft" || state === "qc_pending"
    ? "Not approved. It is saved as a draft; try again."
    : `Not approved. The register shows it as ${state}.`;
}

function unconfirmedMessage(sameValues: boolean): string {
  return sameValues
    ? "Could not confirm whether it was approved. Check the saved hour before pressing again."
    : "Could not confirm whether the earlier values were approved. Your changes are not saved. Check the saved hour before pressing again.";
}

function toReportRows(
  observations: readonly RegisterObservationRead[]
): ReportRow[] {
  return observations.map((observation) => ({
    id: observation.id,
    observed: observation.observed_at
      ? new Date(observation.observed_at)
          .toISOString()
          .slice(0, 16)
          .replace("T", " ")
      : "Unknown",
    message:
      observation.raw_tac ||
      (observation.kind === "SYNOP" && observation.coded) ||
      `Structured ${observation.kind} record`,
    state: observation.state,
  }));
}

async function readLatestObservations(kind: ReportKind): Promise<{
  observations: RegisterObservationRead[];
  state: Exclude<LiveState, "loading">;
}> {
  try {
    const { data, error, response } = await eregisterListRegisterObservations({
      query: { kind, station_id: STATION.number, limit: 24 },
      throwOnError: false,
    });
    if (!error && Array.isArray(data?.observations)) {
      return { observations: data.observations, state: "ready" };
    }
    return {
      observations: [],
      state: response?.status === 403 ? "forbidden" : "unavailable",
    };
  } catch {
    return { observations: [], state: "unavailable" };
  }
}

function lastObservedLabel(
  state: LiveState,
  latest: RegisterObservationRead | undefined
): string {
  if (state === "loading") return "Loading…";
  if (state === "unavailable") return "Unavailable";
  if (state === "forbidden") return "No register access";
  if (!latest?.observed_at) return "No saved observations yet";
  return `${new Date(latest.observed_at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const REGISTER_DEFAULTS: Record<string, string> = Object.fromEntries(
  REGISTER_KEYS.map((key) => [key, ""])
);

/** What names the report, and the wind unit of the station (knots): no reading. */
const NOT_READINGS: ReadonlySet<string> = new Set([
  "report_type",
  "day",
  "time_utc",
  "station_id",
  "observer_initials",
  "wind_indicator",
]);

/** An hour of the register: the paper's YY and GG. */
interface Hour {
  day: string;
  time_utc: string;
}

export function hourOf(at: Date): Hour {
  return {
    day: String(at.getUTCDate()).padStart(2, "0"),
    time_utc: String(at.getUTCHours()).padStart(2, "0"),
  };
}

/** What the register keeps of the values, beside those that it works out itself. */
function toBody(values: Record<string, unknown>) {
  return {
    ...values,
    source: "eregister-workbook",
    validation: "pending_wmo_encoder",
  };
}

/**
 * The form of a new observation. A measurement starts empty: a box nobody filled
 * must never pass for a reading.
 */
export function emptyForm(
  observerName: string | null | undefined,
  hour: Hour
): Record<string, string> {
  return {
    ...REGISTER_DEFAULTS,
    report_type: "AAXX",
    ...hour,
    station_id: STATION.number,
    observer_initials: observerInitials(observerName),
    wind_indicator: "4",
  };
}

export function holdsReadings(values: Record<string, string>): boolean {
  return Object.entries(values).some(
    ([key, value]) => value.trim() !== "" && !NOT_READINGS.has(key)
  );
}

/** Each account and station gets its own form and sending state. */
export function ERegister(props: { keepsTyped: boolean }) {
  const { id } = useSessionUser();
  return <Register key={JSON.stringify([id, STATION.number])} {...props} />;
}

function Register({ keepsTyped }: { keepsTyped: boolean }) {
  const sessionUser = useSessionUser();
  const client = useAccountClient();
  const can = useEregisterCan();
  const canReadRegister = useRegisterAccess();
  const observer =
    sessionUser.full_name || sessionUser.email || "Signed-in user";
  const station = { ...STATION, observer };
  const [view, setView] = useState<"archive" | "new">("archive");
  const [liveObservations, setLiveObservations] = useState<
    RegisterObservationRead[]
  >([]);
  const liveObservationsRef = useRef(liveObservations);
  // A decision or restore read applies to the hour as it was when requested.
  const hourRevisions = useRef(new Map<number, number>());
  const [observationsMayBeStale, setObservationsMayBeStale] = useState(false);
  // A QC decision can complete after the list has rendered again.
  useLayoutEffect(() => {
    liveObservationsRef.current = liveObservations;
  }, [liveObservations]);
  // The clock when the day or the hour was typed, or the hour that an empty form starts
  // with: it gives them their month and year.
  const [typedAt, setTypedAt] = useState(() => new Date());
  const [structuredValues, setStructuredValues] = useState<
    Record<string, string>
  >(() => emptyForm(sessionUser.full_name, hourOf(typedAt)));
  // The full date of the readings. Everything about them names this one, however long
  // the form stays open.
  const observationDate = observationTime(
    structuredValues.day,
    structuredValues.time_utc,
    typedAt
  );
  const observedAt = hourText(observationDate);
  const iso = observationDate.toISOString();
  // The values shown and their date: what a save, an approval or a send is about.
  const formKey = JSON.stringify([iso, structuredValues]);
  // The values the register holds from this form, and the hour its readings were
  // taken for: the hour they were saved for, or that of an entry taken up again.
  const [keptValues, setKeptValues] = useState<string | null>(null);
  const [readingsHour, setReadingsHour] = useState<string | null>(null);
  // One number for each form that was started: an answer to an earlier one is dropped.
  const formRef = useRef(0);
  // And one for each edit: what was checked before it says nothing about these values.
  const editRef = useRef(0);
  const [saving, setSaving] = useState(false);
  const unfinished = holdsReadings(structuredValues) && keptValues !== formKey;
  // Kept in this browser until the register holds it.
  const typed = useTypedEntry(
    sessionUser.id,
    unfinished
      ? {
          readingsHour,
          typedAt: typedAt.toISOString(),
          values: structuredValues,
        }
      : null,
    {
      hour: iso,
      on: keepsTyped,
      refused: useAccountChange() !== null,
      saved: keptValues,
    }
  );
  // The hour was changed under readings of another one.
  const earlierHour =
    readingsHour && readingsHour !== observedAt ? readingsHour : null;
  // Kept here and not in the form, which goes away while the archive is open.
  const [openSigns, setOpenSigns] = useState<readonly string[]>([]);
  const [validationIssues, showValidationIssues] = useState<ValidationIssue[]>(
    []
  );
  // The same list for what still runs: a paste can be refused during a check.
  const issuesRef = useRef<ValidationIssue[]>([]);
  function setValidationIssues(next: SetStateAction<ValidationIssue[]>): void {
    issuesRef.current =
      typeof next === "function" ? next(issuesRef.current) : next;
    showValidationIssues(issuesRef.current);
  }
  /** What the register found, with what this page did not use: only an edit settles that. */
  const withNotTaken = (found: readonly SynopValidationIssue[]) => [
    ...issuesRef.current.filter(({ code }) => code === NOT_TAKEN),
    ...found,
  ];
  // The METAR of the last check, and whether it was asked for with COR.
  const [checkedMetar, setCheckedMetar] = useState<{
    correction: boolean;
    text: string | null;
  } | null>(null);
  const [validationState, setValidationState] = useState<
    "idle" | "checking" | "valid" | "invalid" | "error"
  >("idle");
  const [saveState, setSaveState] = useState<SaveStatus>("idle");
  const [approvalStatus, setApprovalStatus] =
    useState<ApprovalController["status"]>("idle");
  const [approvalMessage, setApprovalMessage] = useState<string | null>(null);
  // What the screen showed when it was announced approved: the values, and the
  // station amounts that the pressures are worked out from.
  const [approvedShown, setApprovedShown] = useState<string | null>(null);
  const [approvalNotes, setApprovalNotes] = useState(0);
  const shownNotes = useRef(new Set<string>());
  const notesReplacement = useRef<RegisterObservationRead | undefined>(
    undefined
  );
  const [replacement, setReplacement] = useState<Replacement | null>(null);
  // True for the whole of an approval run (the lock), whatever message it shows.
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [liveState, setLiveState] = useState<LiveState>("loading");
  // The station's fixed pressure amounts (78958: owner confirmed, seeded).
  const [stationSettings, setStationSettings] =
    useState<StationSettings | null>(null);
  const sendingStation = STATION.number;
  const sendingRequest = useRef(0);
  const [sending, setSendingState] = useState<SendingState>("loading");
  const [sendFrom, setSendFrom] = useState<string | null>();
  const shownKey = JSON.stringify([formKey, stationSettings]);
  const [liveAviation, setLiveAviation] = useState<
    Record<"METAR" | "SPECI", ReportList>
  >({
    METAR: { rows: [], state: "loading" },
    SPECI: { rows: [], state: "loading" },
  });

  useEffect(() => {
    let active = true;
    void readLatestObservations("SYNOP").then(({ observations, state }) => {
      if (!active) return;
      if (state === "ready") {
        // An entry found or saved while the list was loading stays in it.
        setLiveObservations((current) =>
          newestFirst([
            ...current.filter(
              (item) => !observations.some(({ id }) => id === item.id)
            ),
            ...observations,
          ])
        );
      }
      setLiveState(state);
    });
    async function readAviation(kind: "METAR" | "SPECI") {
      const { observations, state } = await readLatestObservations(kind);
      if (!active) return;
      let report: ReportList;
      try {
        report = { rows: toReportRows(observations), state };
      } catch {
        report = { rows: [], state: "unavailable" };
      }
      setLiveAviation((current) => ({ ...current, [kind]: report }));
    }
    void readAviation("METAR");
    void readAviation("SPECI");
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const request = ++sendingRequest.current;
    eregisterGetStationSettings({
      path: { station_id: sendingStation },
      throwOnError: false,
    })
      .then((result) => {
        if (request !== sendingRequest.current) return;
        // A failed read is "unknown": the page must never say "on" for it.
        setSendingState(toSendingState(result.data?.sends_enabled));
        setSendFrom(result.data?.send_from);
        if (result.data) setStationSettings(toSettings(result.data));
      })
      .catch(() => {
        if (request === sendingRequest.current) setSendingState("unknown");
      });
    return () => {
      sendingRequest.current += 1;
    };
  }, []);

  // A save with no answer may have been written: the station is read again
  // before anything more is written over it.
  const saveUnanswered = useRef(false);

  async function saveStationSettings(
    next: StationSettings
  ): Promise<SettingsSaveResult> {
    const path = { station_id: STATION.number };
    if (saveUnanswered.current) {
      const read = await eregisterGetStationSettings({
        path,
        throwOnError: false,
      });
      if (!read.data) return "unknown";
      saveUnanswered.current = false;
      setStationSettings(toSettings(read.data));
      return "read";
    }
    saveUnanswered.current = true; // A call that rejects leaves it set.
    const result = await eregisterPutStationSettings({
      client,
      body: {
        qfe_offset_hpa: next.qfeOffsetHpa,
        qnh_offset_hpa: next.qnhOffsetHpa,
        sea_level_offset_hpa: next.seaLevelOffsetHpa,
        total_correction_hpa: next.totalCorrectionHpa,
      },
      path,
      throwOnError: false,
    });
    // A gateway's error says as little as no answer.
    if (!result.data && (result.response?.status ?? 500) >= 500) {
      return "unknown";
    }
    saveUnanswered.current = false;
    if (result.data) {
      // The register works the values out anew: its earlier copies no longer count.
      storedRef.current.clear();
      setStationSettings(toSettings(result.data));
      return "saved";
    }
    return result.response?.status === 403 ? "forbidden" : "error";
  }

  async function readSendingAgain() {
    const request = ++sendingRequest.current;
    setSendingState("loading");
    try {
      const result = await eregisterGetStationSettings({
        path: { station_id: sendingStation },
        throwOnError: false,
      });
      if (request !== sendingRequest.current) return;
      setSendingState(toSendingState(result.data?.sends_enabled));
      setSendFrom(result.data?.send_from);
    } catch {
      if (request === sendingRequest.current) setSendingState("unknown");
    }
  }

  async function readFirstHour(isCurrent: () => boolean) {
    const request = ++sendingRequest.current;
    const result = await eregisterGetStationSettings({
      path: { station_id: sendingStation },
      throwOnError: false,
    });
    if (!result.data || request !== sendingRequest.current || !isCurrent()) {
      return null;
    }
    setSendingState(toSendingState(result.data.sends_enabled));
    setSendFrom(result.data.send_from);
    return { sendFrom: result.data.send_from ?? null };
  }

  async function setSending(
    enabled: boolean,
    firstHour?: string,
    readHour?: string | null
  ): Promise<SendingResult> {
    const request = ++sendingRequest.current;
    try {
      const result = await eregisterPutStationSending({
        client,
        body: enabled
          ? { enabled, expected_send_from: readHour, send_from: firstHour }
          : { enabled },
        path: { station_id: sendingStation },
        throwOnError: false,
      });
      if (request !== sendingRequest.current) return "error";
      if (result.data) {
        setSendingState(toSendingState(result.data.sends_enabled));
        setSendFrom(result.data.send_from);
        return "saved";
      }
      if (result.response?.status === 403) return "forbidden";
      if (result.response?.status === 409) {
        await readSendingAgain();
        return "changed";
      }
    } catch {
      // Offline or cut off: handled like any other failure below.
    }
    // The switch can have changed although the answer failed or never came.
    if (request === sendingRequest.current) await readSendingAgain();
    return "error";
  }

  // `forSave`: the save goes on with the values that were checked, also when the
  // observer edits them meanwhile. A check that was only asked for is then dropped.
  async function requestValidation(
    forSave: boolean,
    again = true
  ): Promise<{
    issues: SynopValidationIssue[];
    valid: boolean;
  } | null> {
    const form = formRef.current;
    const edit = editRef.current;
    const correction = correctsApproved();
    setValidationState("checking");
    const result = await eregisterValidateSynopObservation({
      client,
      body: {
        workbook: structuredValues,
        observed_at: iso,
        is_correction: correction,
      },
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
      throwOnError: false,
    });
    const edited = edit !== editRef.current;
    if (form !== formRef.current || (edited && !forSave)) return null;
    if (result.error || !result.data) {
      setValidationState("error");
      return null;
    }
    const { normalized, valid } = result.data;
    const issues = withNotTaken(result.data.issues ?? []);
    if (normalized) storedRef.current.set(formKey, toBody({ ...normalized }));
    // The stored form of the values can show that the register holds them as approved
    // already. Then this is no correction after all, and the check is asked once more.
    if (again && !edited && correction !== correctsApproved()) {
      return await requestValidation(forSave, false);
    }
    // The checks run again: that they could not is over.
    setSaveState((current) => (current === "unchecked" ? "idle" : current));
    if (!edited) {
      setCheckedMetar({ correction, text: result.data.expected_metar || null });
    }
    // After an edit only the errors that stop the save are still shown.
    if (!(edited && valid)) {
      setValidationIssues(issues);
      setValidationState(valid ? "valid" : "invalid");
    }
    return { issues, valid };
  }

  // A call that throws (offline) must not leave the form on "checking".
  async function checkObservation(forSave = true) {
    const form = formRef.current;
    const edit = editRef.current;
    try {
      return await requestValidation(forSave);
    } catch {
      const same = forSave || edit === editRef.current;
      if (form === formRef.current && same) setValidationState("error");
      return null;
    }
  }

  // The question is about the notes of an earlier check.
  function closeApprovalQuestion() {
    shownNotes.current.clear();
    notesReplacement.current = undefined;
    setApprovalStatus((current) =>
      current === "confirming" ? "idle" : current
    );
  }

  // Every question of the form is about what it holds. One place closes them all: after
  // an edit, and after an entry that was not used. A new question belongs in here.
  // An answer that comes after it opens none: what asks compares the count.
  const closedCount = useRef(0);
  function closeQuestions() {
    closedCount.current += 1;
    closeApprovalQuestion();
    setReplacement(null);
    sends.cancel();
  }

  // New amounts change what the checks say, so an open question is stale.
  const settingsSeen = useRef(stationSettings);
  useEffect(() => {
    if (settingsSeen.current === stationSettings) return;
    settingsSeen.current = stationSettings;
    closeQuestions();
  });

  async function validateDraft() {
    closeApprovalQuestion();
    await checkObservation(false);
  }

  // The last saved copy of the workbook, so sending an unchanged reading
  // reuses its record instead of saving a duplicate, and the entry that this form
  // may save again without a question.
  const savedRef = useRef<{
    key: string;
    record: RegisterObservationRead;
  } | null>(null);

  // What the register makes of the values keyed: it knows the station amounts, also when
  // this page could not read them.
  const storedRef = useRef<Map<string, RegisterObservationRead["body"]>>(
    new Map()
  );
  // An approval still waiting to be confirmed, and a guard against two at once.
  const unconfirmedRef = useRef<PendingApproval | null>(null);
  const approvingRef = useRef(false);

  // An approval without an answer holds up only its own hour. Any other hour is
  // looked up in the register before it is saved.
  function pendingApproval(): PendingApproval | null {
    const pending = unconfirmedRef.current;
    return pending?.iso === iso ? pending : null;
  }

  function approvalFailure(message: string) {
    const pending = pendingApproval();
    setApprovalStatus("error");
    setApprovalMessage(
      pending ? unconfirmedMessage(pending.key === formKey) : message
    );
  }

  function reviewApprovalNotes(
    issues: readonly ValidationIssue[],
    closed: number,
    confirmed?: RegisterObservationRead
  ): boolean {
    const notes = issues
      .filter((issue) => issue.severity === "warning")
      .map(({ cell, code, field, message }) =>
        JSON.stringify([cell, code, field, message])
      );
    if (earlierHour) notes.push(JSON.stringify([earlierHour]));
    if (notes.every((note) => shownNotes.current.has(note))) return false;
    if (closed !== closedCount.current) {
      approvalFailure(
        "Not approved: the form was changed or left during the check. Read the notes and press again."
      );
      return true;
    }
    for (const note of notes) shownNotes.current.add(note);
    notesReplacement.current = confirmed;
    setApprovalNotes(notes.length);
    setApprovalStatus("confirming");
    return true;
  }

  /** The entries of the list for the hour shown. */
  const ofHour = () =>
    liveObservations.filter(
      (item) => Date.parse(item.observed_at) === observationDate.getTime()
    );

  function holdsShown(body: RegisterObservationRead["body"]): boolean {
    const stored = storedRef.current.get(formKey);
    return (
      (stored !== undefined && sameBody(body, stored)) ||
      holdsValues(body, structuredValues, stationSettings)
    );
  }

  // The id of the accepted observation for this hour holding exactly these values.
  // Saving them again would only make a correction of what was already approved.
  function approvedAsKeyed(): string | null {
    const match = ofHour().find(
      (item) => item.state === "accepted" && holdsShown(item.body)
    );
    return match?.id ?? null;
  }

  // Whether the values shown correct a report that was approved, so its METAR carries
  // COR. A draft that was only changed or replaced does not. Only an hour that the
  // register holds counts: the date of any other one is checked in full.
  function correctsApproved(): boolean {
    const hour = ofHour();
    const live = hour.find(holdsHour);
    if (live?.state === "accepted" && !approvedAsKeyed()) return true;
    return (
      Boolean(live?.supersedes_id) &&
      hour.some((item) => item.state === "superseded" && wasApproved(item))
    );
  }

  // The entry of the hour replaced one that somebody decided on, or one that the list
  // no longer holds. The register cannot tell whether that one was approved, so COR is
  // left to the observer.
  function correctionInDoubt(): boolean {
    const hour = ofHour();
    if (!hour.find(holdsHour)?.supersedes_id || correctsApproved())
      return false;
    const replaced = hour.filter((item) => item.state === "superseded");
    return replaced.length === 0 || replaced.some((item) => item.qc_at);
  }

  // The register holds the values shown, for the hour shown. Saving does not change the
  // hour that the readings were taken for.
  function markKept() {
    setKeptValues(formKey);
    setReadingsHour((known) => known ?? observedAt);
  }

  // The register no longer holds what this form saved: the readings are only here.
  function forgetKept() {
    savedRef.current = null;
    setKeptValues(null);
  }

  // Nothing holds the hour any more, and this page knew an entry for it: somebody
  // rejected that one. The next save makes a new entry, so the observer hears it first.
  function rejectedSince(): SaveOutcome {
    forgetKept();
    advanceHourRevision(iso);
    setLiveObservations((current) =>
      current.map((item) =>
        holdsHour(item) &&
        Date.parse(item.observed_at) === observationDate.getTime()
          ? { ...item, state: "rejected" as const }
          : item
      )
    );
    setSaveState("rejected");
    return { kind: "rejected" };
  }

  async function saveObservation(
    confirmed?: RegisterObservationRead,
    reviewNotes?: (issues: readonly ValidationIssue[]) => boolean
  ): Promise<SaveOutcome> {
    setSaveState("saving");
    // An unclear accept is settled before anything is saved: the register may
    // already hold this hour approved, and a save would correct it.
    const pending = pendingApproval();
    if (pending) {
      const settled = await settleApproval(pending);
      const sameValues = pending.key === formKey;
      if (settled.kind === "unknown") {
        setApprovalStatus("error");
        setApprovalMessage(unconfirmedMessage(sameValues));
        setSaveState("idle");
        return null;
      }
      if (settled.kind === "approved") {
        if (sameValues) {
          await announceApproved(settled.id);
          setSaveState("unchanged");
          markKept();
          return { kind: "approved", id: settled.id };
        }
        announceEarlierApproved();
        setSaveState("idle");
        return null;
      }
    }
    // The list shows these values approved, but somebody may have replaced them since.
    if (approvedAsKeyed()) {
      const now = await checkHour(confirmed);
      if (now.kind === "stop") return now.outcome;
    }
    // Errors block saving and are listed; warnings only advise. Without an answer
    // nothing is listed, so the form has to say that nothing was saved.
    const checked = await checkObservation();
    if (!checked?.valid) {
      setSaveState(checked ? "idle" : "unchecked");
      return null;
    }
    if (reviewNotes?.(checked.issues)) {
      setSaveState("idle");
      return { kind: "review" };
    }
    const record = {
      station_id: STATION.number,
      station_name: STATION.name,
      aerodrome_icao: STATION.icao,
      kind: "SYNOP" as const,
      observed_at: iso,
      body: toBody(structuredValues),
      raw_tac: null,
    };
    // Before anything is written: the register updates an observer's own draft in
    // place and answers 200, so an earlier entry would be gone without a question.
    let hour = await checkHour(confirmed);
    if (hour.kind === "stop") return hour.outcome;
    // A yes only authorises a correction of the entry shown in the question.
    if (!confirmed) {
      const created = await eregisterCreateRegisterObservation({
        client,
        body: record,
        // What this form saw: the register refuses when it holds anything else by now.
        query:
          hour.kind === "free"
            ? { expect_empty: true }
            : { updated_at: hour.holder.updated_at },
        throwOnError: false,
      });
      if (created.response?.status !== 409) return finishSave(created);
      // The hour changed since the look, or this draft was already sent.
      const looked = hour.kind === "replace" ? hour.holder : null;
      hour = await checkHour();
      if (hour.kind === "stop") return hour.outcome;
      if (hour.kind === "free" && looked) return rejectedSince();
      // Another tab of this account saved these values: they are already the draft.
      if (
        hour.kind === "replace" &&
        hour.unchanged &&
        !(looked && sameEntry(looked, hour.holder))
      ) {
        return finishSave({ data: hour.holder });
      }
    }
    if (hour.kind === "free") {
      setSaveState((await hourHolder(iso, true)) ? "archived" : "error");
      return null;
    }
    return await saveCorrection(hour.holder, record.body);
  }

  async function checkHour(
    confirmed?: RegisterObservationRead
  ): Promise<HourCheck> {
    const holder = await hourHolder(iso);
    if (!holder) {
      return ofHour().some(holdsHour)
        ? { kind: "stop", outcome: rejectedSince() }
        : { kind: "free" };
    }
    showHolder(holder);
    const unchanged = holdsShown(holder.body);
    // The list may still be loading, or the hour is older than its 24 rows.
    if (holder.state === "accepted" && unchanged) {
      markApproved(holder, formKey);
      setSaveState("unchanged");
      markKept();
      return { kind: "stop", outcome: { kind: "approved", id: holder.id } };
    }
    // Only the draft that this form saved, as it saved it, is replaced without a yes, or
    // the observer's own with the same values: a save can arrive and its answer not.
    // An approved hour never is, also one approved in this visit: a page left open
    // still shows the hour that is already recorded.
    const saved = savedRef.current?.record;
    const ownDraft =
      holder.state !== "accepted" &&
      ((saved !== undefined && sameEntry(holder, saved)) ||
        (unchanged && holder.actor_id === sessionUser.id));
    const canReplace = confirmed ? sameEntry(holder, confirmed) : ownDraft;
    return canReplace
      ? { kind: "replace", holder, unchanged }
      : { kind: "stop", outcome: { kind: "confirm", holder } };
  }

  function hourRevision(observedAt: string): number {
    return hourRevisions.current.get(Date.parse(observedAt)) ?? 0;
  }

  function advanceHourRevision(observedAt: string): number {
    const revision = hourRevision(observedAt) + 1;
    hourRevisions.current.set(Date.parse(observedAt), revision);
    return revision;
  }

  // The list gives way to what the register holds now, also when it did not show that
  // entry yet: another entry of the hour is no longer the approved one.
  function showHolder(holder: RegisterObservationRead) {
    const hour = Date.parse(holder.observed_at);
    advanceHourRevision(holder.observed_at);
    setLiveObservations((current) =>
      withEntry(current, holder).map((item) =>
        item.id !== holder.id &&
        item.state !== "rejected" &&
        Date.parse(item.observed_at) === hour
          ? { ...item, state: "superseded" as const }
          : item
      )
    );
  }

  /** Puts the API's reply over the row of the same entry. */
  function showReply(updated: RegisterObservationRead) {
    setLiveObservations((current) =>
      current.map((item) =>
        item.id === updated.id
          ? {
              ...updated,
              // The reply can be without the text; the text listed is of the old values.
              coded:
                updated.coded ??
                (JSON.stringify(updated.body) === JSON.stringify(item.body) ||
                sameBody(updated.body, item.body)
                  ? item.coded
                  : null),
            }
          : item
      )
    );
  }

  function showQcDecision(
    updated: RegisterObservationRead,
    submittedRevision?: number
  ) {
    const observedAt = updated.observed_at;
    const currentRevision = hourRevision(observedAt);
    if (
      submittedRevision !== undefined &&
      submittedRevision !== currentRevision
    ) {
      void hourHolder(observedAt).then(
        (holder) => {
          if (hourRevision(observedAt) !== currentRevision) return;
          // Keep the decision on its own entry before applying the current holder.
          if (holder || updated.state === "rejected") showReply(updated);
          if (holder) showHolder(holder);
        },
        () => setObservationsMayBeStale(true)
      );
      return;
    }
    const revision = advanceHourRevision(updated.observed_at);
    showReply(updated);
    if (updated.state !== "rejected" || !updated.supersedes_id) return;
    // The reject reply contains only the correction. Read the restored row.
    const superseded = liveObservationsRef.current.find(
      (item) => item.id === updated.supersedes_id && item.state === "superseded"
    );
    void hourHolder(updated.observed_at).then(
      (restored) => {
        // The API gives versions as fixed-width UTC strings with microseconds.
        if (
          !restored ||
          restored.id !== updated.supersedes_id ||
          hourRevision(updated.observed_at) !== revision ||
          (superseded && restored.updated_at < superseded.updated_at)
        ) {
          return;
        }
        advanceHourRevision(updated.observed_at);
        setLiveObservations((current) =>
          superseded && !current.includes(superseded)
            ? current
            : withEntry(current, restored)
        );
      },
      () => setObservationsMayBeStale(true)
    );
  }

  async function saveCorrection(
    holder: RegisterObservationRead,
    body: Record<string, unknown>
  ): Promise<SaveOutcome> {
    const corrected = await eregisterCorrectRegisterObservation({
      client,
      // The version that was shown: a later one is refused, and the form asks again.
      body: { body },
      path: { observation_id: holder.id },
      query: { updated_at: holder.updated_at },
      throwOnError: false,
    });
    if (corrected.response?.status === 409) {
      // A correction or another save may have won the race since the lookup.
      const next = await hourHolder(holder.observed_at);
      if (!next) return rejectedSince();
      if (!sameEntry(holder, next)) {
        showHolder(next);
        return { kind: "confirm", holder: next };
      }
    }
    return finishSave(corrected, holder.id);
  }

  function finishSave(result: SaveResult, replacedId?: string): SaveOutcome {
    if (result.error || !result.data) {
      if (result.response?.status === 422 && isSynopRefusal(result.error)) {
        setValidationIssues(withNotTaken(result.error.detail.issues));
        setValidationState("invalid");
        setSaveState("idle");
        return null;
      }
      setSaveState("error");
      return null;
    }
    const saved = result.data;
    advanceHourRevision(saved.observed_at);
    setSaveState("saved");
    markKept();
    savedRef.current = { key: formKey, record: saved };
    // An in-place update of the observer's own draft keeps its id. Nothing is cut from
    // the list: COR and a rejection need this entry and the one it replaced.
    setLiveObservations((current) => {
      const others = current.filter((item) => item.id !== saved.id);
      return newestFirst([
        saved,
        ...others.map((item) =>
          item.id === replacedId
            ? { ...item, state: "superseded" as const }
            : item
        ),
      ]);
    });
    setLiveState("ready");
    return { kind: "saved", record: saved };
  }

  // These calls are no mutations, so nothing else looks at the signal before a press.
  function noSignal(): boolean {
    const offline = isOffline(onlineManager.isOnline());
    setSaveState((current) => {
      if (offline) return "offline";
      return current === "offline" ? "idle" : current;
    });
    return offline;
  }

  // A call that throws (offline) must not leave the form on "saving".
  async function persistDraft(
    action: SaveAction,
    confirmed?: RegisterObservationRead,
    closed = closedCount.current
  ): Promise<SaveOutcome> {
    if (action === "draft") closeApprovalQuestion();
    if (noSignal()) return null;
    setSaving(true);
    try {
      const result = await saveObservation(
        confirmed,
        action === "approve"
          ? (issues) => reviewApprovalNotes(issues, closed, confirmed)
          : undefined
      );
      if (result?.kind === "confirm") {
        // Another entry holds the hour, or other values in the same one: the readings
        // are only here, and nothing of them can be sent.
        forgetKept();
        sends.cancel();
        if (closed !== closedCount.current) {
          // Not saved, and said so: the next press asks about what the form holds then.
          setSaveState("error");
          return null;
        }
        setSaveState("idle");
        setApprovalStatus("idle");
        setReplacement({ action, holder: result.holder });
      } else if (
        action === "draft" &&
        (result?.kind === "saved" || result?.kind === "rejected")
      ) {
        setApprovalStatus("idle");
      }
      return result;
    } catch {
      setSaveState("error");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function saveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (approvingRef.current || replacement) return;
    await persistDraft("draft");
  }

  const sends = useObservationSends(async () => {
    if (replacement) return;
    const saved = savedRef.current;
    if (saved?.key === formKey) return saved.record.id;
    const result = await persistDraft("draft");
    if (!result || result.kind === "rejected") return null;
    if (result.kind === "confirm" || result.kind === "review") return;
    return result.kind === "saved" ? result.record.id : result.id;
  });

  // Save and approve on the entry screen: the observer decides their own
  // observation (another person may still review it afterwards).
  function markApproved(approved: RegisterObservationRead, key: string) {
    storedRef.current.set(key, approved.body);
    unconfirmedRef.current = null;
    // An hour outside the newest 24 comes in too, or it could never be emailed.
    advanceHourRevision(approved.observed_at);
    setLiveObservations((current) => withEntry(current, approved));
  }

  // An earlier version is approved; the values shown are not saved.
  function announceEarlierApproved() {
    setApprovedShown(null);
    setApprovalStatus("approved");
    setApprovalMessage(EARLIER_APPROVED_MESSAGE);
  }

  // What the register now says about the approved observation's sends. The
  // accept call succeeds even when a send could not be queued.
  async function announceApproved(id: string) {
    let history: Awaited<ReturnType<typeof sends.track>> = null;
    try {
      history = await sends.track(id);
    } catch {
      history = null;
    }
    setApprovedShown(shownKey);
    setApprovalStatus("approved");
    const failure = history ? failedReason(history) : null;
    if (failure) {
      const partial = history && partialEmail(history);
      setApprovalMessage(
        `Approved, but a send was not queued: ${failure}${partial ? `. ${partial}.` : ""}`
      );
    } else if (history && history.length > 0) {
      setApprovalMessage(`Approved. ${describeSends(history)}.`);
    } else {
      setApprovalMessage(
        "Approved. Check the send history for WIS2 and email."
      );
    }
  }

  // After an accept call that did not answer clearly, ask the register what it
  // holds before saying anything: it may already be approved. An approval found
  // is recorded for the values it was made for; the caller says what that means.
  async function settleApproval(pending: PendingApproval): Promise<Settled> {
    let held: RegisterObservationRead | undefined;
    try {
      const holders = await eregisterListRegisterObservations({
        query: {
          kind: "SYNOP",
          station_id: STATION.number,
          observed_at: pending.iso,
          limit: 10,
        },
        signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
        throwOnError: false,
      });
      checkIfRefused(holders.response);
      held = holders.data?.observations.find((item) => item.id === pending.id);
    } catch {
      held = undefined;
    }
    // The same entry can hold other values by now: what is approved is not ours then.
    if (held && !sameBody(held.body, pending.body)) {
      unconfirmedRef.current = null;
      forgetKept();
      if (holdsHour(held)) showHolder(held);
      return { kind: "changed", approved: held.state === "accepted" };
    }
    if (held?.state === "accepted") {
      markApproved(held, pending.key);
      return { kind: "approved", id: pending.id };
    }
    if (held) {
      unconfirmedRef.current = null;
      if (!(held.state === "draft" || held.state === "qc_pending")) {
        forgetKept();
      }
      return { kind: "held", state: held.state };
    }
    // Unknown: stays pending, so the next save or approval asks again first.
    return { kind: "unknown" };
  }

  async function runApproval(
    confirmed?: RegisterObservationRead,
    closed = closedCount.current
  ) {
    const pending = pendingApproval();
    if (pending) {
      const settled = await settleApproval(pending);
      if (settled.kind === "approved") {
        if (pending.key === formKey) {
          markKept();
          await announceApproved(settled.id);
        } else {
          announceEarlierApproved();
        }
        return;
      }
      if (settled.kind === "unknown") {
        setApprovalStatus("error");
        setApprovalMessage(unconfirmedMessage(pending.key === formKey));
        return;
      }
      // Held and not approved: the approval below goes on with the values shown, and
      // asks first when the entry was changed.
    }
    const result = await persistDraft("approve", confirmed, closed);
    if (result?.kind === "rejected") {
      approvalFailure("Not approved: the observation was not saved.");
      return;
    }
    if (!result) {
      approvalFailure(
        "Not approved: the observation was not saved. Fix any errors above, or try again."
      );
      return;
    }
    if (result.kind === "confirm" || result.kind === "review") return;
    if (result.kind === "approved") {
      await announceApproved(result.id);
      return;
    }
    await acceptSaved(result.record);
  }

  async function acceptSaved(saved: RegisterObservationRead) {
    const { id } = saved;
    if (isOffline(onlineManager.isOnline())) {
      setApprovalStatus("error");
      setApprovalMessage(
        "Saved as a draft. You are offline: the approval was not sent and will not be sent later. Press again when the signal is back."
      );
      return;
    }
    const pending = { body: saved.body, id, iso, key: formKey };
    // Until the register answers clearly, the outcome is not known.
    unconfirmedRef.current = pending;
    let decided: Awaited<
      ReturnType<typeof eregisterAcceptRegisterObservation>
    > | null = null;
    try {
      decided = await eregisterAcceptRegisterObservation({
        client,
        body: { reason: null, updated_at: saved.updated_at },
        path: { observation_id: id },
        throwOnError: false,
      });
    } catch {
      decided = null;
    }
    if (decided?.data) {
      markApproved(decided.data, formKey);
      await announceApproved(id);
      return;
    }
    if (decided?.response?.status === 409) {
      // Another person may have approved exactly these values in the meantime.
      const held = await hourHolder(saved.observed_at).catch(() => undefined);
      if (
        held?.id === id &&
        held.state === "accepted" &&
        holdsShown(held.body)
      ) {
        markApproved(held, formKey);
        await announceApproved(id);
        return;
      }
      unconfirmedRef.current = null;
      forgetKept();
      if (held) showHolder(held);
      setSaveState("idle");
      setApprovalStatus("error");
      setApprovalMessage(
        changedMessage(held?.id === id && held.state === "accepted")
      );
      return;
    }
    if (decided?.response?.status === 403) {
      unconfirmedRef.current = null;
      setApprovalStatus("error");
      setApprovalMessage(
        "Saved as a draft, but you do not have access to approve it."
      );
      return;
    }
    if (decided?.response?.status === PAGE_ACCOUNT_STATUS) {
      unconfirmedRef.current = null;
      setApprovalStatus("error");
      setApprovalMessage(
        "Saved as a draft, but not approved: another person is signed in now. Sign in again in a new tab, then press again."
      );
      return;
    }
    if (decided && isSynopRefusal(decided.error)) {
      unconfirmedRef.current = null;
      setApprovalStatus("error");
      setApprovalMessage(decided.error.detail.message);
      return;
    }
    const settled = await settleApproval(pending);
    if (settled.kind === "approved") {
      await announceApproved(settled.id);
      return;
    }
    setApprovalStatus("error");
    if (settled.kind === "changed") {
      setSaveState("idle");
      setApprovalMessage(changedMessage(settled.approved));
      return;
    }
    setApprovalMessage(
      settled.kind === "held"
        ? heldMessage(settled.state)
        : unconfirmedMessage(true)
    );
  }

  // One approval at a time; anything that throws ends in a message, never a
  // form stuck on "Approving…". The lock is the ref and the busy flag, not the
  // visible status, which moves while a run is still going.
  async function guardedApproval(work: () => Promise<void>) {
    if (approvingRef.current || noSignal()) return;
    approvingRef.current = true;
    setApprovalBusy(true);
    setApprovalStatus("working");
    setApprovalMessage(null);
    try {
      await work();
    } catch {
      approvalFailure(
        "Something went wrong and it is not certain whether it was approved. Check the observation list before trying again."
      );
    } finally {
      approvingRef.current = false;
      setApprovalBusy(false);
    }
  }

  const startApproval = () =>
    guardedApproval(async () => {
      shownNotes.current.clear();
      const closed = closedCount.current;
      const checked = await checkObservation();
      if (!checked?.valid) {
        approvalFailure(
          checked
            ? "Not approved: fix the errors listed above."
            : "Not approved: the checks could not run. Try again."
        );
        return;
      }
      if (reviewApprovalNotes(checked.issues, closed)) return;
      await runApproval(undefined, closed);
    });

  const approval: ApprovalController = {
    busy: approvalBusy,
    cancel: closeApprovalQuestion,
    confirm: () => guardedApproval(() => runApproval(notesReplacement.current)),
    message: approvalMessage,
    start: startApproval,
    status: approvalStatus,
    valuesApproved: approvalStatus === "approved" && approvedShown === shownKey,
    warningCount: approvalNotes,
  };

  async function confirmReplacement() {
    if (!replacement) return;
    const { action, holder } = replacement;
    setReplacement(null);
    if (action === "approve") {
      await guardedApproval(() => runApproval(holder));
    } else {
      await persistDraft("draft", holder);
    }
  }

  // What still runs belongs to the values shown, so a new form waits for its end.
  const working = approvalBusy || saving || sends.pending !== null;

  // Every observation starts empty: a reading of the last hour must never pass
  // for one of this hour.
  function startEmpty(at: Date) {
    typed.startNew();
    resetForm(at);
  }

  function resetForm(at: Date) {
    formRef.current += 1;
    savedRef.current = null;
    closeQuestions();
    setTypedAt(at);
    setStructuredValues(emptyForm(sessionUser.full_name, hourOf(at)));
    setKeptValues(null);
    setReadingsHour(null);
    setValidationIssues([]);
    setOpenSigns([]);
    setCheckedMetar(null);
    setValidationState("idle");
    setSaveState("idle");
    setApprovalStatus("idle");
    setApprovalMessage(null);
    setApprovalNotes(0);
    sends.reset();
    setView("new");
  }

  function heldState(offer: TypedEntry) {
    const holder = holderAt(liveObservations, offer.observedAt);
    if (!holder) {
      const rejected = liveObservations.some(
        (item) =>
          item.state === "rejected" &&
          Date.parse(item.observed_at) === offer.observedAt.getTime()
      );
      return rejected ? "rejected" : null;
    }
    return holder.state === "accepted" ? "approved" : "draft";
  }

  // A save can arrive and its answer not: what the register holds is not offered. Its
  // copy goes too, or it would come back once the hour is corrected or rejected. The
  // list may be old and another tab may need the copy, so the register is asked first.
  const { offers: typedOffers, removeHeld } = typed;
  // Offers that the register does not hold, although the list says so.
  const [notHeld, setNotHeld] = useState<string[]>([]);
  const offers = typedOffers.filter(
    (offer) =>
      notHeld.includes(offerKey(offer)) ||
      !holdsTyped(
        holderAt(liveObservations, offer.observedAt),
        offer,
        stationSettings
      )
  );
  useEffect(() => {
    for (const offer of typedOffers) {
      const listed = holderAt(liveObservations, offer.observedAt);
      if (!holdsTyped(listed, offer, stationSettings)) continue;
      hourHolder(offer.observedAt.toISOString())
        .then((held) => {
          if (holdsTyped(held, offer, stationSettings)) removeHeld(offer);
          else setNotHeld((all) => [...new Set([...all, offerKey(offer)])]);
        })
        // Without an answer the copy stays, and is not offered from this list.
        .catch(() => undefined);
    }
  }, [liveObservations, removeHeld, stationSettings, typedOffers]);

  // What was typed before a reload or in a closed tab, as it was. The observer still
  // checks, saves and approves it.
  async function continueTyped(offer: TypedEntry) {
    // Another form may be started while it is asked who is signed in.
    const [form, edit] = [formRef.current, editRef.current];
    const entry = await typed.takeUp(
      offer,
      () => formRef.current === form && editRef.current === edit
    );
    if (!entry) return;
    const at = new Date(entry.typedAt);
    resetForm(at);
    setStructuredValues((empty) => ({
      ...empty,
      // A field that the form no longer has would be saved unseen.
      ...Object.fromEntries(
        Object.entries(entry.values).filter(
          ([key]) => key in empty || key === "metar_text"
        )
      ),
    }));
    setReadingsHour(entry.readingsHour ?? hourText(entry.observedAt));
  }

  // Readings nobody saved are taken up again under the hour they were keyed for,
  // unless they are known to come from another one.
  function continueEntry() {
    setReadingsHour((known) => known ?? observedAt);
    setView("new");
  }

  const live = liveState === "ready";
  const registerStatus: ReportList = { rows: [], state: liveState };
  const reports: Record<ReportKind, ReportList> = {
    SYNOP: live
      ? { rows: toReportRows(liveObservations), state: "ready" }
      : registerStatus,
    METAR: live ? liveAviation.METAR : registerStatus,
    SPECI: live ? liveAviation.SPECI : registerStatus,
  };
  const latest = latestEntry(liveObservations);
  const latestBody = latest?.body;
  const latestValues: Record<string, string> =
    live && latestBody
      ? Object.fromEntries(
          Object.entries(latestBody).map(([key, value]) => [
            key,
            typeof value === "string" ? value : "",
          ])
        )
      : {};

  if (view === "new") {
    const correction = correctsApproved();
    const metarPreview = metarFromCoded(
      iso,
      withDerived(structuredValues, stationSettings),
      correction
    );
    // A check made before the answer on COR changed no longer counts.
    const expectedMetar =
      checkedMetar?.correction === correction ? checkedMetar.text : undefined;
    // The register sends only accepted observations by email (the default).
    const emailBlocked = approvedAsKeyed() ? null : EMAIL_NEEDS_APPROVAL;

    return (
      <ERegisterWorkbook
        approval={can("eregister.observations.accept") ? approval : undefined}
        canEmail={can("eregister.observations.email")}
        canPublish={can("eregister.observations.publish")}
        correctionInDoubt={correctionInDoubt()}
        earlierHour={earlierHour}
        emailBlocked={emailBlocked}
        expectedMetar={expectedMetar}
        issues={validationIssues}
        metarPreview={metarPreview}
        observedAt={observedAt}
        onBack={() => {
          closeQuestions();
          setView("archive");
        }}
        onCloseQuestions={closeQuestions}
        onOpenSign={(column) =>
          setOpenSigns((open) => [...new Set([...open, column])])
        }
        onSaveStationSettings={
          can("eregister.stations.manage") ? saveStationSettings : undefined
        }
        onStartEmpty={working ? undefined : () => startEmpty(observationDate)}
        onSubmit={saveDraft}
        onValidate={validateDraft}
        onValidationIssuesChange={setValidationIssues}
        onValidationStateChange={setValidationState}
        onValueChange={(key, value) => {
          if (approvingRef.current) return;
          editRef.current += 1;
          typed.touch();
          // The checked METAR belongs to the values it was built from: editing
          // them falls back to the local preview until the next check.
          if (key !== "metar_text") setCheckedMetar(null);
          // Editing after a decision or a question starts the approval over, and a
          // check that still runs is dropped.
          setApprovalStatus("idle");
          setValidationState("idle");
          setSaveState((current) =>
            current === "unchanged" || current === "saved" ? "idle" : current
          );
          closeQuestions();
          if (key === "day" || key === "time_utc") setTypedAt(new Date());
          setStructuredValues((current) => ({ ...current, [key]: value }));
        }}
        openSigns={openSigns}
        replacement={
          replacement
            ? {
                cancel: () => setReplacement(null),
                confirm: can("eregister.observations.correct")
                  ? confirmReplacement
                  : undefined,
                holder: replacement.holder,
                own: replacement.holder.actor_id === sessionUser.id,
              }
            : undefined
        }
        saveStatus={saveState}
        send={sends}
        station={station}
        stationSettings={stationSettings}
        typedCopy={typed.copy}
        typedUnsure={typed.unsure}
        validationStatus={validationState}
        values={structuredValues}
      />
    );
  }

  const lastObserved = lastObservedLabel(liveState, latest);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-3">
        <PageHeader title="Weather Electronic Register" />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => setView("archive")}
            variant={view === "archive" ? "default" : "outline"}
          >
            Observation archive
          </Button>
          {unfinished ? (
            <Button onClick={continueEntry} variant="outline">
              Continue {observedAt.slice(11)} UTC
            </Button>
          ) : (
            <Button
              disabled={working}
              onClick={() => startEmpty(new Date())}
              variant="outline"
            >
              New observation
            </Button>
          )}
          <Button
            nativeButton={false}
            render={<Link href="/wxproducts/hourly/month" />}
            variant="outline"
          >
            Month workbook
          </Button>
          {canReadRegister ? (
            <Button
              nativeButton={false}
              render={<Link href="/wxproducts/hourly/deliveries" />}
              variant="outline"
            >
              WMO deliveries
            </Button>
          ) : null}
          {canReadRegister ? (
            <Button
              nativeButton={false}
              render={<Link href="/wxproducts/hourly/old" />}
              variant="outline"
            >
              Old observations
            </Button>
          ) : null}
        </div>
      </div>

      {unfinished ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm">
          <p role="status">
            The observation of {observedAt.replace("T", " ")} UTC is not saved.
            Continue it, or remove it and start the next one.
          </p>
          <Button
            disabled={working}
            onClick={() => startEmpty(new Date())}
            size="sm"
            variant="outline"
          >
            Remove it and start empty
          </Button>
        </div>
      ) : null}

      {typed.gone ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="alert">
          That entry is no longer kept here: its {KEPT_HOURS} hours are over, or
          another tab continued, saved or removed it.
        </p>
      ) : null}
      {typed.changed ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="alert">
          That entry was changed in another tab, so it was not opened. Read when
          it was last changed, then press the button again.
        </p>
      ) : null}
      {typed.unanswered ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="alert">
          Nothing was done: we could not check who is signed in. Check the
          connection, then press the button again.
        </p>
      ) : null}
      {typed.hidden ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="status">
          An entry that was typed on this computer and not saved cannot be shown
          now. Reload the page to try again.
        </p>
      ) : null}
      <TypedOffers
        account={observer}
        disabled={working || typed.asking}
        heldState={heldState}
        offers={offers}
        onContinue={continueTyped}
        onRemove={typed.remove}
      />

      {liveState === "unavailable" ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="alert">
          The eRegister service is unavailable. No observations are shown until
          it responds.
        </p>
      ) : null}

      {sending === "off" ? (
        <p
          className="rounded-lg border border-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          data-testid="sends-off-banner"
          role="alert"
        >
          Sending is switched off for station {STATION.number}: approved
          observations are recorded only, with no WIS2 file or email. Turn it
          back on when the register becomes the live route.
        </p>
      ) : null}

      {sending === "unknown" && liveState !== "forbidden" ? (
        <p
          className="rounded-lg border border-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          data-testid="sends-unknown-banner"
          role="alert"
        >
          The sending switch for station {STATION.number} could not be read, so
          it is not known whether approved observations are sent. Reload the
          page to check.
        </p>
      ) : null}

      {can("eregister.stations.sending") ? (
        <SendingSwitchCard
          onRead={readFirstHour}
          onSet={setSending}
          sendFrom={sendFrom}
          sending={sending}
          station={sendingStation}
        />
      ) : null}

      {liveState === "forbidden" ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="alert">
          You don't have access to the observation register. Ask an
          administrator for the eRegister observer role.
        </p>
      ) : null}

      {/* Last observation: Section 0 (station card on its right), then Sections 1 and 3 */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-stretch gap-4">
          {REGISTER_SECTIONS.slice(0, 1).map((section) => (
            <RegisterTable
              context={{ station: stationSettings }}
              key={section.title}
              section={section}
              values={latestValues}
            />
          ))}
          <SectionCard className="w-fit max-w-full" title="Observation">
            <dl className="space-y-3 p-4 text-sm">
              <div>
                <dt className="font-medium">{STATION.name}</dt>
                <dd className="text-muted-foreground">
                  Station {STATION.number} ({STATION.icao}) · {STATION.position}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Last observation</dt>
                <dd className="font-medium tabular-nums">{lastObserved}</dd>
              </div>
            </dl>
          </SectionCard>
        </div>
        {REGISTER_SECTIONS.slice(1).map((section) => (
          <RegisterTable
            context={{ station: stationSettings }}
            key={section.title}
            section={section}
            values={latestValues}
          />
        ))}
        <TimeMarks values={latestValues} />
        <PendingSettingsNote settings={stationSettings} />
      </div>

      {live ? (
        <QcQueue
          hourRevision={hourRevision}
          onDecided={showQcDecision}
          userId={sessionUser.id}
        />
      ) : null}

      {/* Daily summaries beside the latest reports */}
      <div className="flex flex-wrap items-start gap-6">
        <SectionCard className="w-fit max-w-full" title="Daily Summaries">
          <p
            className="text-muted-foreground max-w-xs px-4 py-3 text-sm"
            role="status"
          >
            Daily summaries are not connected to the register yet. No figures
            are shown.
          </p>
        </SectionCard>
        <div className="min-w-0 shrink grow basis-80">
          {observationsMayBeStale ? (
            <p
              className="mb-3 rounded-lg border px-4 py-3 text-sm"
              role="alert"
            >
              The observation list may be out of date, so reload the page.
            </p>
          ) : null}
          <LatestReports reports={reports} />
        </div>
      </div>

      <p className="text-muted-foreground text-xs">
        Latest saved records appear once the register service responds. The
        observer accepts each observation, and only accepted observations go to
        WIS2. Another person may review an accepted observation. A correction
        keeps the old observation, struck out.
      </p>
    </div>
  );
}
