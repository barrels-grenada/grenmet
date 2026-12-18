"use client";

import type { CleanerShift, CleanerVisit } from "@barrelsgd/api-client";
import { InstallHint } from "@barrelsgd/pwa-kit/components/install-hint";
import { markInstallValue } from "@barrelsgd/pwa-kit/lib/install-state";
import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useCallback, useEffect, useRef, useState } from "react";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/buttons";
import { MyReports } from "@/components/my-reports";
import { PhotoPicker } from "@/components/photo-picker";
import { ProblemForm } from "@/components/problem-form";
import { ScanPanel } from "@/components/scan-panel";
import { useJobs, WaitingWork } from "@/components/waiting-work";
import type { TodayData } from "@/lib/cleaner-api";
import {
  clockIn,
  completeVisit,
  loadToday,
  reportProblem,
  shiftIsOn,
  startVisit,
} from "@/lib/cleaner-api";
import { takePendingLabel } from "@/lib/pending-label";
import { photoDepsFor, queuePhotos } from "@/lib/photo-queue";
import type { PhotoStore } from "@/lib/photo-store";
import { indexedDbPhotos } from "@/lib/photo-store";
import type { PhotoSetup } from "@/lib/photo-upload";
import { loadPhotoSetup } from "@/lib/photo-upload";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { JanitorSession } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-queue";

type Load =
  | { readonly name: "loading" }
  | { readonly name: "failed"; readonly problem: Problem }
  | { readonly name: "ready"; readonly data: TodayData };

type Panel = "none" | "scan" | "problem" | "reports";

function visitFor(
  visits: readonly CleanerVisit[],
  shift: CleanerShift,
  areaId: number
): CleanerVisit | undefined {
  // Do not rely on the API's order: an open visit first, then the newest.
  const mine = visits.filter(
    (visit) => visit.shiftAssignmentId === shift.id && visit.areaId === areaId
  );
  const open = mine.filter((visit) => !visit.completedAt);
  const pool = open.length > 0 ? open : mine;
  return pool.reduce<CleanerVisit | undefined>(
    (best, visit) =>
      best === undefined ||
      Date.parse(visit.startedAt) > Date.parse(best.startedAt)
        ? visit
        : best,
    undefined
  );
}

/**
 * Open visits whose shift or area is not on screen (an old visit left open, or
 * an area taken off the zone). The visit
 * itself names the area, so it can always be shown and marked done.
 */
function orphans(data: TodayData): CleanerVisit[] {
  // Compare shift and area together: a visit at an area taken off its shift's
  // zone has no row on screen, so it must be listed here.
  const shown = new Set(
    data.shifts.flatMap((shift) =>
      shift.areas.map((area) => `${shift.id}:${area.id}`)
    )
  );
  return data.visits.filter(
    (visit) =>
      !(
        visit.completedAt ||
        shown.has(`${visit.shiftAssignmentId}:${visit.areaId}`)
      )
  );
}

/** Areas a problem can be reported against: those on today's shifts. */
function reportableAreas(data: TodayData) {
  return data.shifts.flatMap((shift) => shift.areas);
}

/** One area's state: Done, done and waiting to send, "Mark done", or not visited. */
function VisitState(props: {
  readonly areaName: string;
  readonly busy: string | null;
  readonly onDone: (visit: CleanerVisit) => void;
  /** Adds a photo to this visit; absent when photos are not set up. */
  readonly onPhoto?: (
    visit: CleanerVisit,
    file: File
  ) => Promise<string | null>;
  readonly visit: CleanerVisit | undefined;
  readonly waiting: boolean;
}) {
  const { visit } = props;
  if (!visit) {
    return <span className="text-pwa-muted text-base">Not visited yet</span>;
  }
  const photo = props.onPhoto ? (
    <PhotoPicker
      label={`Add a photo, ${props.areaName}`}
      onPhoto={(file) => props.onPhoto?.(visit, file) ?? Promise.resolve(null)}
    />
  ) : null;
  if (visit.completedAt || props.waiting) {
    return (
      <>
        <span className="text-base font-semibold">
          {visit.completedAt ? "Done" : "Done, waiting to send"}
        </span>
        {photo}
      </>
    );
  }
  return (
    <>
      <button
        className={PRIMARY_BUTTON}
        disabled={props.busy !== null}
        onClick={() => props.onDone(visit)}
        type="button"
      >
        {props.busy === visit.id ? "Saving…" : `Mark ${props.areaName} done`}
      </button>
      {photo}
    </>
  );
}

/** A shift's clock-in: a live region that is always mounted, the button and any refusal. */
function ClockInRow(props: {
  readonly clockedIn: boolean;
  readonly disabled: boolean;
  readonly onClockIn: () => void;
  readonly open: boolean;
  readonly pending: boolean;
  readonly problem: Problem | null;
  readonly shiftName: string;
}) {
  return (
    <>
      <p className="text-lg font-semibold" role="status">
        {props.clockedIn ? "You are clocked in." : null}
      </p>
      {!props.clockedIn && props.open ? (
        <button
          aria-label={`Clock in, ${props.shiftName}`}
          className={PRIMARY_BUTTON}
          disabled={props.disabled}
          onClick={props.onClockIn}
          type="button"
        >
          {props.pending ? "Clocking in…" : "Clock in"}
        </button>
      ) : null}
      {props.problem ? (
        <p className="text-pwa-bad text-lg" role="alert">
          {problemMessage(props.problem)}
        </p>
      ) : null}
    </>
  );
}

/**
 * Today: the signed-in cleaner's shifts and areas, scanning an area's label to
 * record a visit, and reporting a problem. With no signal a scan, a "done" and a
 * report wait in the work queue (localStorage) and go out once on reconnect. A failed load says so with "Try again" and never shows sample data.
 */
export function TodayTab(props: {
  readonly now?: () => Date;
  /** The work queue made above the tabs; without it nothing is kept for later. */
  readonly queue?: WorkOutbox<WorkPayload> | null;
  /** The signed-in person's id: waiting photos are kept under it. */
  readonly ownerId?: string | null;
  /** Where waiting photos are kept; the phone's IndexedDB unless a test says otherwise. */
  readonly photos?: PhotoStore;
  readonly session: JanitorSession;
}) {
  const { session, queue, ownerId } = props;
  const photoStore = props.photos ?? indexedDbPhotos;
  const [photoSetup, setPhotoSetup] = useState<PhotoSetup | null>(null);
  const jobs = useJobs(queue);
  const pendingCount = jobs.filter((job) => job.status === "pending").length;
  const lastPending = useRef(0);
  // Visits marked done on this phone that the server has not heard about yet.
  const doneWaiting = new Set(
    jobs.flatMap((job) =>
      job.status === "pending" && job.payload.type === "complete"
        ? [job.payload.visitId]
        : []
    )
  );
  const clock = props.now;
  const [load, setLoad] = useState<Load>({ name: "loading" });
  const [panel, setPanel] = useState<Panel>("none");
  const [scanning, setScanning] = useState(false);
  const [scanProblem, setScanProblem] = useState<Problem | null>(null);
  const [doneId, setDoneId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionProblem, setActionProblem] = useState<Problem | null>(null);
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
  // A refresh can still be waiting on the network when the tab closes; its
  // answer is then dropped instead of updating a screen that is gone.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const outcome = await loadToday(session, clock ? clock() : new Date());
    if (!mounted.current) {
      return;
    }
    if (outcome.ok) {
      setActionProblem(null);
      // Photos are optional: learn whether they are set up, and keep the last answer
      // when there is no signal (the organisation id is needed to send later).
      const setup = await loadPhotoSetup(session);
      if (!mounted.current) {
        return;
      }
      if (setup.ok) {
        setPhotoSetup(setup.value);
      }
    }
    // A refresh that fails keeps what is on screen (the phone may have lost
    // signal since it loaded), so a visit can still be saved for later.
    setLoad((previous) => {
      if (outcome.ok) {
        return { name: "ready", data: outcome.value };
      }
      return previous.name === "ready"
        ? previous
        : { name: "failed", problem: outcome.problem };
    });
  }, [session, clock]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Waiting work that has just gone out changes the list: load it again.
  useEffect(() => {
    if (pendingCount < lastPending.current) {
      void refresh();
    }
    lastPending.current = pendingCount;
  }, [pendingCount, refresh]);

  /** Saves work for later when there is no signal. True when it was kept. */
  async function keep(
    problem: Problem | null,
    payload: WorkPayload,
    key?: string
  ): Promise<boolean> {
    if (queue && problem?.kind === "no-signal") {
      await queue.enqueue(payload.type, payload, key);
      return true;
    }
    return false;
  }

  async function onToken(token: string) {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setScanning(true);
    setScanProblem(null);
    setActionProblem(null);
    // One key for the first try and any retry from the queue.
    const key = crypto.randomUUID();
    const offline = typeof navigator !== "undefined" && !navigator.onLine;
    const outcome = offline
      ? ({ ok: false, problem: { kind: "no-signal" } } as const)
      : await startVisit(session, token, key);
    const kept = await keep(
      outcome.ok ? null : outcome.problem,
      { type: "scan", qrToken: token },
      key
    );
    busy.current = false;
    setScanning(false);
    if (kept) {
      setPanel("none");
      setNotice(
        "Saved on this phone. The visit is recorded when you have signal."
      );
      return;
    }
    if (outcome.ok) {
      markInstallValue("janitor");
      setPanel("none");
      setNotice(`Visit started at ${outcome.value.areaName}.`);
      await refresh();
      return;
    }
    setScanProblem(outcome.problem);
    if (outcome.problem.kind === "visit-open") {
      await refresh();
    }
  }

  const start = useRef(onToken);
  start.current = onToken;
  const ready = load.name === "ready";
  useEffect(() => {
    // A label opened with the phone's own camera starts its visit once Today is up.
    if (!ready) {
      return;
    }
    const token = takePendingLabel();
    if (token !== null) {
      setPanel("scan");
      void start.current(token);
    }
  }, [ready]);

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

  async function markDone(visit: CleanerVisit) {
    if (busy.current) {
      return;
    }
    busy.current = true;
    setDoneId(visit.id);
    setNotice(null);
    setActionProblem(null);
    const offline = typeof navigator !== "undefined" && !navigator.onLine;
    const outcome = offline
      ? ({ ok: false, problem: { kind: "no-signal" } } as const)
      : await completeVisit(session, visit.id);
    const kept = await keep(outcome.ok ? null : outcome.problem, {
      type: "complete",
      visitId: visit.id,
      areaName: visit.areaName,
    });
    busy.current = false;
    setDoneId(null);
    if (kept) {
      setNotice(
        `${visit.areaName} is saved as done. It sends when you have signal.`
      );
      return;
    }
    if (outcome.ok) {
      setNotice(`${visit.areaName} is done.`);
      await refresh();
      return;
    }
    setActionProblem(outcome.problem);
  }

  const photoDeps = photoDepsFor(queue, ownerId, photoSetup, photoStore);

  async function addVisitPhoto(visit: CleanerVisit, file: File) {
    const refused = await queuePhotos(photoDeps, [file], visit.areaName, {
      kind: "visit",
      id: visit.id,
    });
    if (!refused) {
      setNotice("Photo kept. It sends when you have signal.");
    }
    return refused;
  }

  async function sendReport(
    report: Parameters<typeof reportProblem>[1],
    files: readonly File[]
  ) {
    const areaName =
      load.name === "ready"
        ? (reportableAreas(load.data).find((area) => area.id === report.areaId)
            ?.name ?? "this area")
        : "this area";
    // One key for the first try and any retry from the queue, so the server
    // files the report once even when an answer is lost.
    const key = crypto.randomUUID();
    const offline = typeof navigator !== "undefined" && !navigator.onLine;
    const outcome = offline
      ? ({ ok: false, problem: { kind: "no-signal" } } as const)
      : await reportProblem(session, { ...report, idempotencyKey: key });
    const kept = await keep(
      outcome.ok ? null : outcome.problem,
      { type: "report", areaName, ...report },
      key
    );
    if (kept || outcome.ok) {
      const refused = await queuePhotos(
        photoDeps,
        files,
        areaName,
        outcome.ok
          ? { kind: "problem", id: outcome.value.id }
          : { kind: "problem-key", key, report }
      );
      setPanel("none");
      setNotice(
        [
          kept
            ? "Saved on this phone. Your report is sent when you have signal."
            : "Your report was sent to your supervisor.",
          refused,
        ]
          .filter(Boolean)
          .join(" ")
      );
      return null;
    }
    return outcome.problem;
  }

  return (
    <section aria-labelledby="today-title" className="flex flex-col gap-5">
      <h2 className="text-2xl font-semibold tracking-tight" id="today-title">
        Today
      </h2>

      {load.name === "loading" ? (
        <p className="text-pwa-muted text-lg" role="status">
          Loading your shifts…
        </p>
      ) : null}

      {load.name === "failed" ? (
        <section className="flex flex-col gap-3">
          <p
            className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg"
            role="alert"
          >
            {problemMessage(load.problem)}
          </p>
          <button
            className={PRIMARY_BUTTON}
            onClick={() => {
              setLoad({ name: "loading" });
              void refresh();
            }}
            type="button"
          >
            Try again
          </button>
        </section>
      ) : null}

      {notice ? (
        <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
          {notice}
        </p>
      ) : null}

      {queue ? <WaitingWork queue={queue} /> : null}

      {load.name === "ready" &&
      load.data.shifts.length === 0 &&
      orphans(load.data).length === 0 ? (
        <section className="bg-pwa-surface flex flex-col gap-2 rounded-xl p-4">
          <p className="text-lg font-semibold" role="status">
            No shift today
          </p>
          <p className="text-pwa-muted text-base">
            If you expected one, ask your supervisor.
          </p>
        </section>
      ) : null}

      {load.name === "ready" && orphans(load.data).length > 0 ? (
        <section
          aria-labelledby="earlier-title"
          className="bg-pwa-surface flex flex-col gap-3 rounded-xl p-4"
        >
          <h3 className="text-lg font-semibold" id="earlier-title">
            Still open from earlier
          </h3>
          <ul className="flex flex-col gap-2">
            {orphans(load.data).map((visit) => (
              <li className="flex flex-col gap-2" key={visit.id}>
                <span className="text-lg">{visit.areaName}</span>
                <VisitState
                  areaName={visit.areaName}
                  busy={doneId}
                  onDone={(open) => void markDone(open)}
                  onPhoto={photoDeps ? addVisitPhoto : undefined}
                  visit={visit}
                  waiting={doneWaiting.has(visit.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {load.name === "ready"
        ? load.data.shifts.map((shift) => (
            <section
              aria-label={`${shift.shiftName}, ${shift.zoneName}`}
              className="bg-pwa-surface flex flex-col gap-3 rounded-xl p-4"
              key={shift.id}
            >
              <div>
                <h3 className="text-lg font-semibold">{shift.shiftName}</h3>
                <p className="text-pwa-muted text-base">
                  {shift.startsAt} to {shift.endsAt} · {shift.zoneName}
                </p>
                {shift.note ? <p className="text-base">{shift.note}</p> : null}
              </div>
              <ClockInRow
                clockedIn={clockedIn.has(shift.id)}
                disabled={clockingId !== null}
                onClockIn={() => void onClockIn(shift.id)}
                open={shiftIsOn(shift, clock ? clock() : new Date())}
                pending={clockingId === shift.id}
                problem={
                  clockProblem?.shiftId === shift.id
                    ? clockProblem.problem
                    : null
                }
                shiftName={shift.shiftName}
              />
              <ul className="flex flex-col gap-2">
                {shift.areas.map((area) => {
                  const visit = visitFor(load.data.visits, shift, area.id);
                  return (
                    <li
                      className="border-pwa-rule flex flex-col gap-2 border-t-2 pt-2"
                      key={area.id}
                    >
                      <span className="text-lg">{area.name}</span>
                      <VisitState
                        areaName={area.name}
                        busy={doneId}
                        onDone={(open) => void markDone(open)}
                        onPhoto={photoDeps ? addVisitPhoto : undefined}
                        visit={visit}
                        waiting={visit ? doneWaiting.has(visit.id) : false}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        : null}

      {actionProblem ? (
        <p className="text-pwa-bad text-lg" role="alert">
          {problemMessage(actionProblem)}
        </p>
      ) : null}

      {panel === "scan" ? (
        <ScanPanel
          busy={scanning}
          onClose={() => setPanel("none")}
          onToken={(token) => void onToken(token)}
          problem={scanProblem}
        />
      ) : null}

      {panel === "problem" && load.name === "ready" ? (
        <ProblemForm
          areas={reportableAreas(load.data)}
          onCancel={() => setPanel("none")}
          onSend={sendReport}
          photosEnabled={photoDeps !== null}
        />
      ) : null}

      {panel === "reports" ? (
        <MyReports onClose={() => setPanel("none")} session={session} />
      ) : null}

      {panel === "none" && load.name === "ready" ? (
        <div className="flex flex-col gap-3">
          <button
            className={PRIMARY_BUTTON}
            onClick={() => {
              setNotice(null);
              setScanProblem(null);
              setPanel("scan");
            }}
            type="button"
          >
            Scan an area label
          </button>
          {reportableAreas(load.data).length > 0 ? (
            <button
              className={SECONDARY_BUTTON}
              onClick={() => {
                setNotice(null);
                setPanel("problem");
              }}
              type="button"
            >
              Report a problem
            </button>
          ) : (
            <p className="text-pwa-muted text-base">
              You can report a problem when you have a shift with areas.
            </p>
          )}
          <button
            className={SECONDARY_BUTTON}
            onClick={() => {
              setNotice(null);
              setPanel("reports");
            }}
            type="button"
          >
            My reports
          </button>
        </div>
      ) : null}

      <InstallHint
        afterVisits={3}
        appId="janitor"
        benefit="Open Janitor from your home screen at the start of every shift."
        title="Install Janitor"
      />
    </section>
  );
}
