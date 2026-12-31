"use client";

import type { CleanerArea, CleanerVisit } from "@barrelsgd/api-client";
import { useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import { markInstallValue } from "@barrelsgd/pwa-kit/lib/install-state";
import type { SessionCaller } from "@barrelsgd/pwa-kit/lib/owner-call";
import { callerFor } from "@barrelsgd/pwa-kit/lib/owner-call";
import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AreaScreen } from "@/components/area-screen";
import { MyReports } from "@/components/my-reports";
import type { NewReport } from "@/components/problem-form";
import { AreaChoice, ProblemForm } from "@/components/problem-form";
import { ScanScreen } from "@/components/scan-screen";
import { TodayList } from "@/components/today-list";
import { useJobs } from "@/components/waiting-work";
import type { TodayData } from "@/lib/cleaner-api";
import {
  clockIn,
  completeVisit,
  loadToday,
  reportProblem,
  startVisit,
} from "@/lib/cleaner-api";
import type { DoneArea, Stay, VisitRef } from "@/lib/day";
import {
  areaOfLabel,
  dayOf,
  nextArea,
  nextTodayChange,
  photoTargetOf,
  relevantDay,
  reportableAreas,
  stayOf,
  stayOfScan,
  visitWaitsAt,
  withVisit,
} from "@/lib/day";
import type { DroppedWork } from "@/lib/dropped-work";
import { labelAreaCode } from "@/lib/label";
import { takePendingLabel } from "@/lib/pending-label";
import { photoDepsFor, queuePhotos } from "@/lib/photo-queue";
import type { PhotoStore } from "@/lib/photo-store";
import { indexedDbPhotos } from "@/lib/photo-store";
import type { PhotoSetup } from "@/lib/photo-upload";
import { loadPhotoSetup } from "@/lib/photo-upload";
import type { Outcome, Problem } from "@/lib/problems";
import { problemMessage, sessionEnded } from "@/lib/problems";
import type { ReportView } from "@/lib/reports";
import type { JanitorSession } from "@/lib/session";
import type { ScanRef, WorkJobOf, WorkPayload } from "@/lib/work-queue";
import { onQueuedVisit, refusalMessage } from "@/lib/work-queue";

type Load =
  | { readonly name: "loading" }
  | { readonly name: "failed"; readonly problem: Problem }
  | { readonly name: "ready"; readonly data: TodayData };

/** The area screen's own memory: which visit it was opened for. */
interface OpenArea {
  /** Photos kept since the screen opened, to tell how many have gone out. */
  readonly photos: number;
  /** The waiting scan it began with, if any; it stays when the visit gets its id. */
  readonly scanKey: string | null;
  readonly stay: Stay;
}

interface ReportArea {
  readonly id: number;
  readonly name: string;
}

type Tab = "today" | "reports" | "me";

type Panel =
  | { readonly name: "none" }
  | { readonly name: "scan" }
  | { readonly name: "area" }
  | {
      readonly name: "problem";
      readonly from: "area" | "reports";
      readonly area: ReportArea | null;
    };

const NO_PANEL: Panel = { name: "none" };
/** Kept for the person who tapped: no signal, or their session ended just then. */
const KEEP_KINDS: readonly Problem["kind"][] = ["no-signal", "session-ended"];
const NO_SIGNAL = { ok: false, problem: { kind: "no-signal" } } as const;

/** Problems that say nothing about the report itself: it is kept and sent later. */
const SEND_LATER: readonly Problem["kind"][] = [
  "no-signal",
  "failed",
  "rate-limited",
  // It waits for the cleaner who wrote it, whoever is signed in by then.
  "session-ended",
];

function isOffline(): boolean {
  return typeof navigator !== "undefined" && !navigator.onLine;
}

function sameVisit(a: VisitRef, b: VisitRef): boolean {
  if (a.kind === "visit") {
    return b.kind === "visit" && a.id === b.id;
  }
  return b.kind === "scan" && a.key === b.key;
}

/** This visit's photo jobs, whether it is known by its id or by its waiting scan. */
function photoJobs(
  jobs: readonly WorkJobOf[],
  ref: VisitRef,
  scanKey: string | null
): WorkJobOf[] {
  return jobs.filter(({ payload }) => {
    if (payload.type !== "photo") {
      return false;
    }
    const { target } = payload;
    return (
      (target.kind === "visit" &&
        ref.kind === "visit" &&
        target.id === ref.id) ||
      (target.kind === "visit-key" && target.scan.key === scanKey)
    );
  });
}

/** The screen a report goes back to, by name. */
function problemBackTo(
  from: "area" | "reports",
  area: ReportArea | null
): string {
  return from === "area" ? (area?.name ?? "Today") : "Reports";
}

/** All that can be told from the loaded day; empty until there is one. */
function knownDay(load: Load, jobs: readonly WorkJobOf[], now: Date) {
  if (load.name !== "ready") {
    return { areas: [], data: null, day: null, next: null };
  }
  const { data } = load;
  const shown = relevantDay(data, jobs, now);
  const day = dayOf(shown, jobs, now);
  return { areas: reportableAreas(shown), data, day, next: nextArea(day, now) };
}

/** What the area screen shows, from the day as it is known now and the waiting work. */
function areaFacts(
  open: OpenArea,
  stays: readonly Stay[],
  jobs: readonly WorkJobOf[],
  scanVisits: ReadonlyMap<string, CleanerVisit>
) {
  const { scanKey } = open;
  // A refused scan has no visit. Another open visit at the same door is not it.
  const scan = jobs.find(
    (job) => job.key === scanKey && job.status === "rejected"
  );
  // A scan that has gone out is the visit the server answered it with.
  const visit = scanKey === null ? undefined : scanVisits.get(scanKey);
  const own = visit ? stayOf(visit, open.stay.onShift) : open.stay;
  const stay = scan
    ? open.stay
    : (stays.find((item) => sameVisit(item.ref, own.ref)) ?? own);
  const mine = photoJobs(jobs, stay.ref, scanKey);
  const photosWaiting = mine.filter((job) => job.status === "pending").length;
  const photo = mine.find((job) => job.status === "rejected");
  return {
    photoRefused: photo ? refusalMessage(photo.rejectCode) : null,
    photosSent: photo ? 0 : Math.max(0, open.photos - photosWaiting),
    photosWaiting,
    scanRefused: scan ? refusalMessage(scan.rejectCode) : null,
    stay,
  };
}

/**
 * The day as the server last told it. Loaded on the start, on each return to
 * Today, when the phone comes out of the pocket, and when waiting work has gone out.
 */
function useToday(props: {
  readonly clock: (() => Date) | undefined;
  readonly onLoaded: () => void;
  readonly pendingCount: number;
  readonly session: SessionCaller;
  readonly tab: Tab;
}) {
  const { clock, onLoaded, pendingCount, session, tab } = props;
  const [load, setLoad] = useState<Load>({ name: "loading" });
  const [photoSetup, setPhotoSetup] = useState<PhotoSetup | null>(null);
  // A refresh can still be waiting on the network when the screen closes; its
  // answer is then dropped instead of updating a screen that is gone.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // An answer that a newer one has overtaken is old news.
  const asked = useRef(0);
  const answered = useRef(0);
  // Answers about single visits, by the last list asked for before them: such a
  // list may be older than the answer, and the next one may not come.
  const latest = useRef<TodayData | null>(null);
  const heard = useRef(
    new Map<string, { readonly asked: number; readonly visit: CleanerVisit }>()
  );
  const hear = useCallback((visit: CleanerVisit) => {
    heard.current.set(visit.id, { asked: asked.current, visit });
    if (latest.current) {
      latest.current = withVisit(latest.current, visit);
      setLoad({ name: "ready", data: latest.current });
    }
  }, []);
  /** The list asked for as number `mine`, with the answers that may be newer. */
  const withHeard = useCallback((data: TodayData, mine: number) => {
    let known = data;
    for (const [id, answer] of heard.current) {
      if (answer.asked < mine) {
        heard.current.delete(id);
      } else {
        known = withVisit(known, answer.visit);
      }
    }
    return known;
  }, []);
  /** Asks for the day again. Returns the newest one known, whoever asked for it. */
  const refresh = useCallback(async (): Promise<TodayData | null> => {
    asked.current += 1;
    const mine = asked.current;
    const outcome = await loadToday(session, clock ? clock() : new Date());
    if (!mounted.current || mine < answered.current) {
      return latest.current;
    }
    if (outcome.ok) {
      answered.current = mine;
      onLoaded();
      // Photos are optional: learn whether they are set up, and keep the last answer
      // when there is no signal (the organisation id is needed to send later).
      const setup = await loadPhotoSetup(session);
      if (!mounted.current || mine < answered.current) {
        return latest.current;
      }
      if (setup.ok) {
        setPhotoSetup(setup.value);
      }
    }
    if (outcome.ok) {
      latest.current = withHeard(outcome.value, mine);
      setLoad({ name: "ready", data: latest.current });
      return latest.current;
    }
    // A refresh that fails keeps what is on screen (the phone may have lost
    // signal since it loaded), so a visit can still be saved for later.
    setLoad((previous) =>
      previous.name === "ready"
        ? previous
        : { name: "failed", problem: outcome.problem }
    );
    return latest.current;
  }, [session, clock, onLoaded, withHeard]);

  const loadedTab = useRef<Tab | null>(null);
  useEffect(() => {
    const first = loadedTab.current === null;
    if (loadedTab.current === tab) {
      return;
    }
    loadedTab.current = tab;
    if (first || tab === "today") {
      void refresh();
    }
  }, [tab, refresh]);

  useEffect(() => {
    const onShow = () => {
      if (!document.hidden) {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [refresh]);

  const lastPending = useRef(0);
  useEffect(() => {
    if (pendingCount < lastPending.current) {
      void refresh();
    }
    lastPending.current = pendingCount;
  }, [pendingCount, refresh]);

  return { hear, load, photoSetup, refresh, setLoad };
}

/** Redraws an open Today screen when its loaded shifts or rounds change with time. */
function useTodayClock(
  clock: (() => Date) | undefined,
  load: Load,
  isShowingToday: boolean
): Date {
  const [, redraw] = useState(0);
  const now = clock ? clock() : new Date();
  const next =
    isShowingToday && load.name === "ready"
      ? nextTodayChange(load.data.shifts, now)
      : null;

  useEffect(() => {
    if (next === null) {
      return;
    }
    const current = clock ? clock().getTime() : Date.now();
    const timer = setTimeout(() => redraw((tick) => tick + 1), next - current);
    return () => clearTimeout(timer);
  }, [clock, next]);

  return now;
}

/** Runs `onChange` when the person goes to another tab, not on the first screen. */
function useTabChange(tab: Tab, onChange: () => void) {
  const lastTab = useRef(tab);
  useEffect(() => {
    if (lastTab.current !== tab) {
      lastTab.current = tab;
      onChange();
    }
  }, [tab, onChange]);
}

/** Where the problem is, when no scan has told it, then what it is. */
function ProblemScreen(props: {
  readonly area: ReportArea | null;
  readonly areas: readonly CleanerArea[];
  readonly backTo: string;
  readonly onBack: () => void;
  readonly onChoose: (area: CleanerArea) => void;
  readonly onSend: (
    areaName: string,
    report: NewReport,
    files: readonly File[],
    key: string
  ) => Promise<Problem | null>;
  readonly photosEnabled: boolean;
}) {
  const { area, backTo, onBack } = props;
  if (area === null) {
    return (
      <AreaChoice
        areas={props.areas}
        backTo={backTo}
        onBack={onBack}
        onChoose={props.onChoose}
      />
    );
  }
  return (
    <ProblemForm
      area={area}
      backTo={backTo}
      onBack={onBack}
      onSend={(report, files, key) =>
        props.onSend(area.name, report, files, key)
      }
      photosEnabled={props.photosEnabled}
    />
  );
}

/**
 * The cleaner's work: Today, the label camera, the area being cleaned, a problem
 * report and the Reports tab. It stays mounted on every tab, so a day loaded
 * with signal is still there without it. With no signal a scan, a "done", a
 * photo and a report wait in the work queue (localStorage) and go out once. A
 * failed load says so with "Try again" and never shows sample data.
 */
export function CleanerWork(props: {
  /** This person's waiting work that got too old and was deleted unsent. */
  readonly dropped?: readonly DroppedWork[];
  readonly now?: () => Date;
  /** Told when a screen takes the whole phone, so the tabs can step aside. */
  readonly onWholeScreen?: (whole: boolean) => void;
  /** The signed-in person's id: waiting photos are kept under it, and calls run only as them. */
  readonly ownerId?: string | null;
  /** Where waiting photos are kept; the phone's IndexedDB unless a test says otherwise. */
  readonly photos?: PhotoStore;
  /** The work queue made above the tabs; without it nothing is kept for later. */
  readonly queue?: WorkOutbox<WorkPayload> | null;
  readonly session: JanitorSession;
  readonly tab?: Tab;
}) {
  const { queue, ownerId, onWholeScreen } = props;
  const session = useMemo(
    () =>
      ownerId ? callerFor(props.session, ownerId, sessionEnded) : props.session,
    [props.session, ownerId]
  );
  const tab = props.tab ?? "today";
  const photoStore = props.photos ?? indexedDbPhotos;
  const jobs = useJobs(queue);
  const pendingCount = jobs.filter((job) => job.status === "pending").length;
  const clock = props.now;
  const [panel, setPanel] = useState<Panel>(NO_PANEL);
  const wholeScreen = panel.name !== "none";
  const [openArea, setOpenArea] = useState<OpenArea | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanProblem, setScanProblem] = useState<Problem | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionProblem, setActionProblem] = useState<Problem | null>(null);
  // Set once a whole screen has been closed: the list then takes the focus.
  const [cameBack, setCameBack] = useState(false);
  const [reports, setReports] = useState<readonly ReportView[] | null>(null);
  const [clockedIn, setClockedIn] = useState<ReadonlySet<string>>(new Set());
  const [clockingId, setClockingId] = useState<string | null>(null);
  const [clockProblem, setClockProblem] = useState<{
    readonly shiftId: string;
    readonly problem: Problem;
  } | null>(null);
  const busy = useRef(false);
  // One key per shift until the server has answered, so a retry after a lost
  // answer returns the same record. Memory only: nothing is stored on the phone.
  const clockKeys = useRef(new Map<string, string>());
  const forgetProblem = useCallback(() => setActionProblem(null), []);
  const { hear, load, photoSetup, refresh, setLoad } = useToday({
    clock,
    onLoaded: forgetProblem,
    pendingCount,
    session,
    tab,
  });
  const now = useTodayClock(clock, load, tab === "today" && !wholeScreen);

  // The visits that waiting scans turned into, by the scan's key.
  const [scanVisits, setScanVisits] = useState<
    ReadonlyMap<string, CleanerVisit>
  >(new Map());
  useEffect(
    () =>
      onQueuedVisit((visit, scanKey, workOf) => {
        // Sent for the person before, and answered after this one took over.
        if (ownerId && workOf !== ownerId) {
          return;
        }
        hear(visit);
        if (scanKey !== null) {
          setScanVisits((previous) => new Map(previous).set(scanKey, visit));
        }
      }),
    [hear, ownerId]
  );

  // Counts every change of screen. An answer that comes after the person has gone
  // on must not take them back: it compares the count from before it asked.
  const screens = useRef(0);
  const tabs = useRef(0);

  // A notice belongs to the tab it was made on.
  const startTab = useCallback(() => {
    screens.current += 1;
    tabs.current += 1;
    setNotice(null);
    setCameBack(false);
    document.documentElement.scrollTop = 0;
  }, []);
  useTabChange(tab, startTab);

  useEffect(() => {
    onWholeScreen?.(wholeScreen);
  }, [onWholeScreen, wholeScreen]);

  // What a line or an open area says of dropped work ("it sends by itself", "photo
  // sent") is no longer true.
  const { dropped } = props;
  useEffect(() => {
    if (dropped && dropped.length > 0) {
      setNotice(null);
      setOpenArea((open) => open && { ...open, photos: 0 });
      setPanel((open) => (open.name === "area" ? NO_PANEL : open));
    }
  }, [dropped]);

  const { areas, data, day, next } = knownDay(load, jobs, now);

  function show(target: Panel) {
    screens.current += 1;
    if (target.name === "none") {
      setCameBack(true);
    }
    setPanel(target);
  }

  function enter(stay: Stay) {
    setNotice(null);
    setScanProblem(null);
    setActionProblem(null);
    setOpenArea({
      photos: 0,
      scanKey: stay.ref.kind === "scan" ? stay.ref.key : null,
      stay,
    });
    show({ name: "area" });
  }

  /** Opens the area only for someone who still waits on `screen`; the list has it too. */
  function enterFrom(screen: number, stay: Stay) {
    if (screens.current === screen) {
      enter(stay);
    }
  }

  /** Saves work for later when the problem is one of `kinds`. True when it was kept. */
  async function keep(
    problem: Problem | null,
    payload: WorkPayload,
    key?: string,
    kinds: readonly Problem["kind"][] = KEEP_KINDS
  ): Promise<boolean> {
    if (queue && problem && kinds.includes(problem.kind)) {
      await queue.enqueue(payload.type, payload, key);
      return true;
    }
    return false;
  }

  /** The visit already open at the area this label names. */
  function openVisitAt(token: string, from: TodayData | null): Stay | null {
    const code = labelAreaCode(token);
    if (!(from && code)) {
      return null;
    }
    const { stays } = dayOf(from, queue?.list() ?? [], now);
    return stays.find((stay) => stay.areaCode === code) ?? null;
  }

  /** A scan kept for later: its area opens when the list knows the label. */
  function enterWaiting(scan: ScanRef, screen: number) {
    if (screens.current !== screen) {
      return;
    }
    const place = data
      ? areaOfLabel(data, scan.qrToken, new Date(scan.scannedAt))
      : null;
    if (place) {
      enter(stayOfScan(place.area, scan));
      return;
    }
    show(NO_PANEL);
    setNotice("Saved on this phone. It sends when you have signal.");
  }

  /** Opened on another phone, or before this list was loaded: go to that visit. */
  async function enterOpenVisit(token: string, screen: number) {
    const latest = await refresh();
    const found = openVisitAt(token, latest);
    if (found) {
      enterFrom(screen, found);
    }
  }

  function scanNow(qrToken: string): ScanRef {
    const at = clock ? clock() : new Date();
    return { key: crypto.randomUUID(), qrToken, scannedAt: at.toISOString() };
  }

  async function onToken(token: string) {
    if (busy.current) {
      return;
    }
    setNotice(null);
    setScanProblem(null);
    setActionProblem(null);
    // Only a signed label opens an area. An old one says so, also without signal.
    if (labelAreaCode(token) === null) {
      setScanProblem({ kind: "label-old" });
      return;
    }
    // Scanning the door again on the way back in opens the same visit.
    const already = openVisitAt(token, data);
    if (already) {
      enter(already);
      return;
    }
    const screen = screens.current;
    // Earlier work at this area goes first, so this scan joins the queue behind it.
    if (queue && visitWaitsAt(token, data, queue.list())) {
      const scan = scanNow(token);
      const { key, qrToken, scannedAt } = scan;
      void queue.enqueue("scan", { type: "scan", qrToken, scannedAt }, key);
      enterWaiting(scan, screen);
      return;
    }
    busy.current = true;
    setScanning(true);
    // One key for the first try and any retry from the queue. The phone's time
    // goes only with a scan that waited: sent now, the server's clock is better.
    const { key, scannedAt } = scanNow(token);
    const outcome = isOffline()
      ? NO_SIGNAL
      : await startVisit(session, { key, qrToken: token });
    const kept = await keep(
      outcome.ok ? null : outcome.problem,
      { type: "scan", qrToken: token, scannedAt },
      key
    );
    busy.current = false;
    setScanning(false);
    if (kept) {
      enterWaiting({ key, qrToken: token, scannedAt }, screen);
      return;
    }
    if (outcome.ok) {
      markInstallValue("janitor");
      hear(outcome.value);
      enterFrom(screen, stayOf(outcome.value));
      await refresh();
      return;
    }
    setScanProblem(outcome.problem);
    if (outcome.problem.kind === "visit-open") {
      await enterOpenVisit(token, screen);
    }
  }

  const start = useRef(onToken);
  start.current = onToken;
  const ready = load.name === "ready";
  useEffect(() => {
    // A label opened with the phone's own camera starts its visit once Today is
    // up and on screen. The camera here stays off: the label has been read.
    if (!(ready && tab === "today")) {
      return;
    }
    const token = takePendingLabel();
    if (token !== null) {
      void start.current(token);
    }
  }, [ready, tab]);

  async function onClockIn(shiftId: string) {
    if (busy.current) {
      return;
    }
    // The key first: if it cannot be made, nothing is left marked busy.
    let key = clockKeys.current.get(shiftId);
    if (key === undefined) {
      key = crypto.randomUUID();
      clockKeys.current.set(shiftId, key);
    }
    busy.current = true;
    setClockingId(shiftId);
    setNotice(null);
    setClockProblem(null);
    const outcome = await clockIn(
      session,
      shiftId,
      key,
      clock ? clock() : new Date()
    );
    busy.current = false;
    setClockingId(null);
    if (outcome.ok || outcome.problem.kind === "already-clocked-in") {
      clockKeys.current.delete(shiftId);
      setClockedIn((previous) => new Set(previous).add(shiftId));
      return;
    }
    if (outcome.problem.kind === "clock-in-closed") {
      clockKeys.current.delete(shiftId);
    }
    setClockProblem({ shiftId, problem: outcome.problem });
  }

  /** A refusal for someone who left the screen that would say it, but not the tab. */
  function tellAway(screen: number, tabThen: number, words: string) {
    if (screens.current !== screen && tabs.current === tabThen) {
      setNotice(words);
    }
  }

  async function markDone(stay: Stay) {
    if (busy.current) {
      return;
    }
    const screen = screens.current;
    const tabThen = tabs.current;
    busy.current = true;
    setSaving(true);
    setNotice(null);
    setActionProblem(null);
    const { areaName, ref } = stay;
    let outcome: Outcome<CleanerVisit>;
    let payload: WorkPayload;
    if (ref.kind === "visit") {
      payload = { type: "complete", visitId: ref.id, areaName };
      outcome = isOffline() ? NO_SIGNAL : await completeVisit(session, ref.id);
    } else {
      // The visit's id is not known here. The queue sends the scan first, then this.
      const { key, qrToken, scannedAt } = ref;
      payload = {
        type: "complete-scan",
        areaName,
        scan: { key, qrToken, scannedAt },
      };
      outcome = NO_SIGNAL;
    }
    const kept = await keep(outcome.ok ? null : outcome.problem, payload);
    busy.current = false;
    setSaving(false);
    const stayed = screens.current === screen;
    if (!(kept || outcome.ok)) {
      if (stayed) {
        setActionProblem(outcome.problem);
      }
      tellAway(
        screen,
        tabThen,
        `${areaName} was not saved as done. Open it to try again.`
      );
      return;
    }
    // Before the list is asked again: without that answer the area would stay open
    // here, and the next scan of its label would go back to this visit.
    if (outcome.ok) {
      hear(outcome.value);
    }
    if (stayed) {
      show(NO_PANEL);
    }
    if (tabs.current === tabThen) {
      setNotice(
        kept
          ? `${areaName} is saved as done. It sends by itself.`
          : `${areaName} is done.`
      );
    }
    if (!kept) {
      await refresh();
    }
  }

  const photoDeps = photoDepsFor(queue, ownerId, photoSetup, photoStore);

  function addVisitPhoto(areaName: string, ref: VisitRef, file: File) {
    return queuePhotos(photoDeps, [file], areaName, photoTargetOf(ref));
  }

  async function addDonePhoto(done: DoneArea, file: File) {
    const refused = await addVisitPhoto(done.area.name, done.ref, file);
    if (!refused) {
      setNotice(`Photo kept for ${done.area.name}. It sends by itself.`);
    }
    return refused;
  }

  async function addAreaPhoto(stay: Stay, file: File) {
    const refused = await addVisitPhoto(stay.areaName, stay.ref, file);
    if (!refused) {
      setNotice(null);
      setOpenArea((previous) =>
        previous && previous.stay === openArea?.stay
          ? { ...previous, photos: previous.photos + 1 }
          : previous
      );
    }
    return refused;
  }

  /** Back to where the report was begun. */
  function leaveProblem(from: "area" | "reports") {
    show(from === "area" ? { name: "area" } : NO_PANEL);
  }

  /** Asks where it is only when there is a choice. */
  function beginReport() {
    const [first, second] = areas;
    setNotice(null);
    show({
      name: "problem",
      from: "reports",
      area: first && !second ? first : null,
    });
  }

  async function sendReport(
    areaName: string,
    from: "area" | "reports",
    report: NewReport,
    files: readonly File[],
    key: string
  ) {
    const screen = screens.current;
    const tabThen = tabs.current;
    // The time is for a report that has to wait; one sent now takes the server's.
    const made = {
      ...report,
      scannedAt: (clock ? clock() : new Date()).toISOString(),
    };
    const outcome = isOffline()
      ? NO_SIGNAL
      : await reportProblem(session, { ...report, idempotencyKey: key });
    const kept = await keep(
      outcome.ok ? null : outcome.problem,
      { type: "report", areaName, ...made },
      key,
      SEND_LATER
    );
    if (!(kept || outcome.ok)) {
      // Someone who went back does not see the form say it.
      tellAway(
        screen,
        tabThen,
        `Your report about ${areaName} was not sent. ${problemMessage(outcome.problem)}`
      );
      return outcome.problem;
    }
    const refused = await queuePhotos(
      photoDeps,
      files,
      areaName,
      outcome.ok
        ? { kind: "problem", id: outcome.value.id }
        : { kind: "problem-key", key, report: made }
    );
    if (screens.current === screen) {
      leaveProblem(from);
    }
    const words = kept
      ? "Saved on this phone. Your report sends by itself."
      : "Your report was sent to your supervisor.";
    // Said also to someone who went back meanwhile, so they do not report it twice.
    if (tabs.current === tabThen) {
      setNotice(refused ? `${words} ${refused}` : words);
    }
    return null;
  }

  /** From the camera, an area or a report, back to the tab it was opened on. */
  function leaveWhole() {
    setNotice(null);
    setScanProblem(null);
    setActionProblem(null);
    show(NO_PANEL);
  }
  useBackStep(wholeScreen, leaveWhole);
  useBackStep(panel.name === "problem" && panel.from === "area", () =>
    leaveProblem("area")
  );

  if (tab === "me") {
    return null;
  }

  if (panel.name === "scan") {
    return (
      <ScanScreen
        busy={scanning}
        next={next?.area.name ?? null}
        onBack={() => {
          setScanProblem(null);
          show(NO_PANEL);
        }}
        onToken={(token) => void onToken(token)}
        problem={scanProblem}
      />
    );
  }

  if (panel.name === "problem") {
    const { area, from } = panel;
    return (
      <ProblemScreen
        area={area}
        areas={areas}
        backTo={problemBackTo(from, area)}
        onBack={() => leaveProblem(from)}
        onChoose={(chosen) => show({ name: "problem", from, area: chosen })}
        onSend={(areaName, report, files, key) =>
          sendReport(areaName, from, report, files, key)
        }
        photosEnabled={photoDeps !== null}
      />
    );
  }

  if (panel.name === "area" && openArea) {
    const facts = areaFacts(openArea, day?.stays ?? [], jobs, scanVisits);
    const { stay } = facts;
    const reportHere = () => {
      setNotice(null);
      show({
        name: "problem",
        from: "area",
        area: { id: stay.areaId, name: stay.areaName },
      });
    };
    const canReport = areas.some((area) => area.id === stay.areaId);
    return (
      <AreaScreen
        busy={saving}
        notice={facts.photoRefused ?? notice}
        now={now}
        onBack={() => {
          setNotice(null);
          setActionProblem(null);
          show(NO_PANEL);
        }}
        onDone={() => void markDone(stay)}
        onPhoto={photoDeps ? (file) => addAreaPhoto(stay, file) : undefined}
        onProblem={canReport ? reportHere : undefined}
        photosSent={facts.photosSent}
        photosWaiting={facts.photosWaiting}
        problem={actionProblem}
        refused={facts.scanRefused}
        stay={stay}
      />
    );
  }

  if (tab === "reports") {
    return (
      <MyReports
        canReport={areas.length > 0}
        known={reports}
        notice={notice}
        now={clock}
        onKnown={setReports}
        onReport={beginReport}
        queue={queue}
        session={session}
        takeFocus={cameBack}
      />
    );
  }

  return (
    <TodayList
      clock={{
        clockedIn,
        onClockIn: (shiftId) => void onClockIn(shiftId),
        pendingId: clockingId,
        problem: clockProblem,
      }}
      day={day}
      failed={load.name === "failed" ? load.problem : null}
      notice={notice}
      now={now}
      onDonePhoto={photoDeps ? addDonePhoto : undefined}
      onEnter={enter}
      onRetry={() => {
        setLoad({ name: "loading" });
        void refresh();
      }}
      onScan={() => {
        setNotice(null);
        setScanProblem(null);
        show({ name: "scan" });
      }}
      problem={scanProblem}
      queue={queue}
      scanning={scanning}
      takeFocus={cameBack}
    />
  );
}
