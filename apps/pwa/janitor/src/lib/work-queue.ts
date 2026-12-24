// What the cleaner's phone keeps when there is no signal (ADR-0079, offline
// amendment): a scanned label, a visit to finish, a problem report. They wait in
// the pwa-kit work outbox (localStorage under `janitor.work.<user id>`, so it survives closing the app) and go out once, in
// order, when the connection returns. Photos wait as blobs in IndexedDB
// (`photo-store.ts`) and as `photo` jobs here.

import type {
  CleanerProblemPropertiesCategoryEnum,
  CleanerVisit,
} from "@barrelsgd/api-client";
import type {
  OwnedSession,
  SessionCaller,
} from "@barrelsgd/pwa-kit/lib/owner-call";
import { ownedSender } from "@barrelsgd/pwa-kit/lib/owner-call";
import type { WorkJob, WorkResult } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  isWorkJobExpired,
  webStorageWorkStore,
} from "@barrelsgd/pwa-kit/lib/work-outbox";
import { completeVisit, reportProblem, startVisit } from "@/lib/cleaner-api";
import { recordDropped, sweepDropped } from "@/lib/dropped-work";
import type { PhotoStore } from "@/lib/photo-store";
import { indexedDbPhotos, purgeUnreferencedPhotos } from "@/lib/photo-store";
import { attachPhoto, uploadPhoto } from "@/lib/photo-upload";
import type { Outcome, Problem } from "@/lib/problems";
import { sessionEnded } from "@/lib/problems";

/**
 * A label scanned without signal. `key` is its waiting job's key: starting the
 * visit again with it always answers with the one visit, so later steps can
 * find a visit whose id this phone never heard.
 */
export interface ScanRef {
  readonly key: string;
  readonly qrToken: string;
  /** The phone's clock when the label was read, ISO 8601. */
  readonly scannedAt: string;
}

export type WorkPayload =
  | {
      readonly type: "scan";
      readonly qrToken: string;
      /** Missing on a job kept by an older version; `storedAt` stands in. */
      readonly scannedAt?: string;
    }
  | {
      readonly type: "complete";
      readonly visitId: string;
      readonly areaName: string;
    }
  | {
      /** "Done" at an area whose scan had no signal, so its visit id is unknown. */
      readonly type: "complete-scan";
      readonly areaName: string;
      readonly scan: ScanRef;
    }
  | {
      readonly type: "report";
      readonly areaId: number;
      readonly areaName: string;
      readonly category: CleanerProblemPropertiesCategoryEnum;
      readonly description: string;
      /** When "Send" was pressed. Missing on a job kept by an older version; `storedAt` stands in. */
      readonly scannedAt?: string;
    }
  | {
      readonly type: "photo";
      readonly areaName: string;
      /** The photo's key in IndexedDB (`photo-store.ts`). */
      readonly blobId: string;
      /** Set once the upload finished, so a retry only attaches. */
      readonly fileId?: string;
      /** Failed tries so far; at `MAX_PHOTO_ATTEMPTS` the photo is given up (the cleaner is told). */
      readonly attempts?: number;
      /** Not tried again before this time (ISO 8601), so a broken upload is not hammered. */
      readonly notBefore?: string;
      readonly organisationId: string;
      readonly target: PhotoTarget;
    };

/** What a waiting photo attaches to: a record the server knows, or a report still waiting. */
export type PhotoTarget =
  | { readonly kind: "visit"; readonly id: string }
  | { readonly kind: "visit-key"; readonly scan: ScanRef }
  | { readonly kind: "problem"; readonly id: string }
  | {
      readonly kind: "problem-key";
      /** The waiting report job's key: the API answers a repeat with the first report. */
      readonly key: string;
      readonly report: {
        readonly areaId: number;
        readonly category: CleanerProblemPropertiesCategoryEnum;
        readonly description: string;
        readonly scannedAt?: string;
      };
    };

export type WorkJobOf = WorkJob<WorkPayload>;

const STORAGE_PREFIX = "janitor.work.";

function isScanRef(value: unknown): value is ScanRef {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v.key === "string" &&
    typeof v.qrToken === "string" &&
    typeof v.scannedAt === "string"
  );
}

export function isWorkPayload(value: unknown): value is WorkPayload {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  switch (v.type) {
    case "scan":
      return (
        typeof v.qrToken === "string" &&
        (v.scannedAt === undefined || typeof v.scannedAt === "string")
      );
    case "complete-scan":
      return typeof v.areaName === "string" && isScanRef(v.scan);
    case "complete":
      return typeof v.visitId === "string" && typeof v.areaName === "string";
    case "report":
      return (
        typeof v.areaId === "number" &&
        typeof v.areaName === "string" &&
        typeof v.category === "string" &&
        typeof v.description === "string" &&
        (v.scannedAt === undefined || typeof v.scannedAt === "string")
      );
    case "photo":
      return (
        typeof v.blobId === "string" &&
        typeof v.areaName === "string" &&
        typeof v.organisationId === "string" &&
        typeof v.target === "object" &&
        v.target !== null &&
        (v.fileId === undefined || typeof v.fileId === "string")
      );
    default:
      return false;
  }
}

export function localStorageOrNull(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** One storage key per person; `ownerId` is the opaque user id, never an email. */
export function workStore(ownerId: string, storage = localStorageOrNull()) {
  return webStorageWorkStore<WorkPayload>(
    `${STORAGE_PREFIX}${ownerId}`,
    storage,
    isWorkPayload
  );
}

/** What an outbox of this person's queue is made with, in whichever window. */
export function queueOf(ownerId: string) {
  return {
    lockName: `${STORAGE_PREFIX}${ownerId}`,
    onExpired: (jobs: readonly WorkJobOf[]) => jobsExpired(jobs),
    ownerId,
    store: workStore(ownerId),
  };
}

/** One stored job, as counted on a screen before a press deletes it. */
export interface CountedJob {
  readonly key: string;
  readonly ownerId: string;
  /** The server did not accept it, and its owner has not dismissed the notice. */
  readonly refused: boolean;
}

export const countedJob = (job: WorkJobOf): CountedJob => ({
  key: job.key,
  ownerId: job.ownerId,
  refused: job.status === "rejected",
});

/** Everybody who has a queue on this phone. */
function ownersIn(storage: Storage | null): string[] {
  const owners: string[] = [];
  for (let i = 0; i < (storage?.length ?? 0); i += 1) {
    const key = storage?.key(i);
    if (key?.startsWith(STORAGE_PREFIX)) {
      owners.push(key.slice(STORAGE_PREFIX.length));
    }
  }
  return owners;
}

/** The jobs on this phone, waiting or refused, of everyone `whose` accepts. */
export function jobsOf(
  whose: (ownerId: string) => boolean,
  storage = localStorageOrNull()
): CountedJob[] {
  try {
    const now = new Date();
    return ownersIn(storage)
      .filter(whose)
      .flatMap((ownerId) =>
        workStore(ownerId, storage)
          .load()
          .filter((job) => !isWorkJobExpired(job, now))
          .map((job) => ({ ...countedJob(job), ownerId }))
      );
  } catch {
    return []; // A phone that refuses storage has nothing waiting in it.
  }
}

/**
 * Deletes exactly these jobs and their photos. The only way work leaves this phone
 * unsent, apart from its age: whatever a screen did not count stays under the person
 * who made it.
 */
export function deleteJobs(
  counted: readonly CountedJob[],
  storage = localStorageOrNull(),
  photos: PhotoStore = indexedDbPhotos
): void {
  try {
    for (const ownerId of new Set(counted.map((job) => job.ownerId))) {
      const keys = new Set(
        counted.filter((job) => job.ownerId === ownerId).map((job) => job.key)
      );
      const store = workStore(ownerId, storage);
      const jobs = store.load();
      for (const { key, payload } of jobs) {
        if (keys.has(key) && payload.type === "photo") {
          void photos.remove(payload.blobId).catch(() => undefined);
        }
      }
      const left = jobs.filter((job) => !keys.has(job.key));
      if (left.length > 0) {
        store.save(left);
      } else {
        storage?.removeItem(`${STORAGE_PREFIX}${ownerId}`);
      }
    }
  } catch {
    // A phone that refuses storage has nothing stored to delete.
  }
}

/** A phone that says it is online but gets no answer tries again by itself. */
const RETRY_AFTER_MS = 30_000;

/** Whether a failed call may be tried again later, or is the server's final answer. */
function decide(
  problem: Problem,
  refusals: readonly Problem["kind"][]
): WorkResult<WorkPayload> {
  if (refusals.includes(problem.kind)) {
    return { outcome: "rejected", code: problem.kind };
  }
  return {
    outcome: "retry",
    retryAfterMs:
      problem.kind === "rate-limited"
        ? problem.retryAfterSeconds * 1000
        : RETRY_AFTER_MS,
  };
}

/** What the server says for good about a label. */
const SCAN_REFUSALS: readonly Problem["kind"][] = [
  "label-unknown",
  "scan-too-old",
  "not-on-shift",
  "visit-open",
  "forbidden",
];
const DONE_REFUSALS: readonly Problem["kind"][] = ["forbidden", "visit-gone"];
const REPORT_REFUSALS: readonly Problem["kind"][] = [
  "not-on-shift",
  "report-invalid",
  "report-too-old",
  "forbidden",
];

type VisitListener = (
  visit: CleanerVisit,
  scanKey: string | null,
  ownerId: string
) => void;
const visitListeners = new Set<VisitListener>();

/**
 * Tells the screens what the server answered about a visit when waiting work went
 * out, with the key of the scan that started it and whose work it was. The list may not load right
 * after, and it does not say which scan a visit came from. Returns the stop.
 */
export function onQueuedVisit(listener: VisitListener): () => void {
  visitListeners.add(listener);
  return () => {
    visitListeners.delete(listener);
  };
}

/** Passes the answer on, and tells the screens when it holds a visit. */
function heard(
  outcome: Outcome<CleanerVisit>,
  scanKey: string | null,
  ownerId: string
): Outcome<CleanerVisit> {
  if (outcome.ok) {
    for (const listener of visitListeners) {
      listener(outcome.value, scanKey, ownerId);
    }
  }
  return outcome;
}

/** "Done" for a visit this phone knows only by its scan: ask for its id, then finish it. */
async function finishScannedVisit(
  session: SessionCaller,
  scan: ScanRef,
  ownerId: string
): Promise<WorkResult<WorkPayload>> {
  const visit = await startVisit(session, scan);
  if (!visit.ok) {
    return decide(visit.problem, SCAN_REFUSALS);
  }
  const outcome = heard(
    await completeVisit(session, visit.value.id),
    scan.key,
    ownerId
  );
  return outcome.ok
    ? { outcome: "sent" }
    : decide(outcome.problem, DONE_REFUSALS);
}

/**
 * Sends one job as the signed-in cleaner. A label that is not recognised, an
 * area off the shift and a refused report are final; no connection, a busy
 * server and an ended session are tried again (the work waits for its owner).
 * A job is only ever sent as the person who made it (`ownedSender`).
 * A scan whose key the server knows returns the first visit (sent); an open
 * visit from another start is a refusal the cleaner reads.
 */
export function workSender(
  signedIn: OwnedSession,
  photos: PhotoStore = indexedDbPhotos
) {
  const send = async (
    job: WorkJobOf,
    session: SessionCaller
  ): Promise<WorkResult<WorkPayload>> => {
    const { payload } = job;
    if (payload.type === "scan") {
      // The job's key matches a start whose answer was lost, exactly.
      const outcome = heard(
        await startVisit(session, {
          key: job.key,
          qrToken: payload.qrToken,
          scannedAt: payload.scannedAt ?? job.storedAt,
        }),
        job.key,
        job.ownerId
      );
      return outcome.ok
        ? { outcome: "sent" }
        : decide(outcome.problem, SCAN_REFUSALS);
    }
    if (payload.type === "complete") {
      const outcome = heard(
        await completeVisit(session, payload.visitId),
        null,
        job.ownerId
      );
      return outcome.ok
        ? { outcome: "sent" }
        : decide(outcome.problem, DONE_REFUSALS);
    }
    if (payload.type === "complete-scan") {
      return await finishScannedVisit(session, payload.scan, job.ownerId);
    }
    if (payload.type === "photo") {
      return await sendPhoto(session, photos, payload, new Date());
    }
    const outcome = await reportProblem(session, {
      areaId: payload.areaId,
      category: payload.category,
      description: payload.description,
      idempotencyKey: job.key,
      scannedAt: payload.scannedAt ?? job.storedAt,
    });
    return outcome.ok
      ? { outcome: "sent" }
      : decide(outcome.problem, REPORT_REFUSALS);
  };
  return ownedSender(signedIn, send, sessionEnded);
}

type PhotoPayload = Extract<WorkPayload, { type: "photo" }>;

const PHOTO_REFUSALS: readonly Problem["kind"][] = [
  "photo-refused",
  "photo-unavailable",
  "photo-limit",
  "forbidden",
  "not-on-shift",
  "report-invalid",
  "report-too-old",
  "label-unknown",
  "scan-too-old",
  "visit-open",
];

/** A photo is given up after this many failed tries (missing bucket CORS, a refused PUT, a busy store). */
export const MAX_PHOTO_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 60_000;

/**
 * A photo that could not be sent now. It never holds the line (`skip`): scans,
 * "Mark done" and reports behind it go out. Each failure waits twice as long
 * (1, 2, 4, 8 minutes); the fifth gives the photo up and says so.
 */
async function photoLater(
  photos: PhotoStore,
  payload: PhotoPayload,
  fileId: string | undefined,
  problem: Problem,
  now: Date
): Promise<WorkResult<WorkPayload>> {
  if (problem.kind === "session-ended") {
    // Says nothing about the photo: it waits for its owner, with what is done so far.
    return { outcome: "retry", payload: { ...payload, fileId } };
  }
  const attempts = (payload.attempts ?? 0) + 1;
  if (PHOTO_REFUSALS.includes(problem.kind) || attempts >= MAX_PHOTO_ATTEMPTS) {
    await photos.remove(payload.blobId).catch(() => undefined);
    const code = PHOTO_REFUSALS.includes(problem.kind)
      ? problem.kind
      : "photo-failed";
    return { outcome: "rejected", code };
  }
  const wait = BACKOFF_BASE_MS * 2 ** (attempts - 1);
  return {
    outcome: "skip",
    retryAfterMs: wait,
    payload: {
      ...payload,
      attempts,
      fileId,
      notBefore: new Date(now.getTime() + wait).toISOString(),
    },
  };
}

interface PhotoRecord {
  readonly id: string;
  readonly kind: "visit" | "problem";
}

/** The record a photo attaches to. One known only by its key is asked for again: same key, same record. */
async function recordOf(
  session: SessionCaller,
  target: PhotoTarget
): Promise<Outcome<PhotoRecord>> {
  if (target.kind === "problem-key") {
    const report = await reportProblem(session, {
      ...target.report,
      idempotencyKey: target.key,
    });
    return report.ok
      ? { ok: true, value: { kind: "problem", id: report.value.id } }
      : report;
  }
  if (target.kind === "visit-key") {
    const visit = await startVisit(session, target.scan);
    return visit.ok
      ? { ok: true, value: { kind: "visit", id: visit.value.id } }
      : visit;
  }
  return { ok: true, value: { kind: target.kind, id: target.id } };
}

/** Sends one photo: find the record, upload, attach, then forget the bytes. */
async function sendPhoto(
  session: SessionCaller,
  photos: PhotoStore,
  payload: PhotoPayload,
  now: Date
): Promise<WorkResult<WorkPayload>> {
  if (payload.notBefore !== undefined && new Date(payload.notBefore) > now) {
    return {
      outcome: "skip",
      retryAfterMs: new Date(payload.notBefore).getTime() - now.getTime(),
    };
  }
  const stored = await photos.get(payload.blobId).catch(() => undefined);
  if (!stored) {
    return { outcome: "rejected", code: "photo-refused" };
  }
  const record = await recordOf(session, payload.target);
  if (!record.ok) {
    return await photoLater(
      photos,
      payload,
      payload.fileId,
      record.problem,
      now
    );
  }
  const target = record.value;
  let { fileId } = payload;
  if (fileId === undefined) {
    const uploaded = await uploadPhoto(
      session,
      payload.organisationId,
      stored.blob
    );
    if (!uploaded.ok) {
      return await photoLater(
        photos,
        payload,
        undefined,
        uploaded.problem,
        now
      );
    }
    fileId = uploaded.value;
  }
  const attached = await attachPhoto(session, target, fileId);
  if (attached.ok || attached.problem.kind === "photo-attached") {
    await photos.remove(payload.blobId).catch(() => undefined);
    return { outcome: "sent" };
  }
  // A finished upload is remembered so the next try only attaches.
  return await photoLater(photos, payload, fileId, attached.problem, now);
}

/** What a waiting job is, in words a cleaner reads. */
export function jobLabel(payload: {
  readonly areaName?: string;
  readonly type: WorkPayload["type"];
}): string {
  switch (payload.type) {
    case "scan":
      return "Area visit";
    case "complete":
    case "complete-scan":
      return `${payload.areaName} marked done`;
    case "report":
      return `Problem report, ${payload.areaName}`;
    case "photo":
      return `Photo, ${payload.areaName}`;
    default:
      return "Waiting";
  }
}

/** Why a job was refused, for the line under it. */
export function refusalMessage(code: string | undefined): string {
  switch (code) {
    case "label-unknown":
      return "The label was not recognised, so no visit was recorded.";
    case "scan-too-old":
      return "The scan was too old to send, so no visit was recorded. Tell your supervisor.";
    case "report-too-old":
      return "The report was too old to send. Tell your supervisor what you saw.";
    case "not-on-shift":
      return "The area was not on your shift then, so this was not taken. Tell your supervisor.";
    case "photo-failed":
      return "The photo could not be sent after several tries. Take it again.";
    case "photo-refused":
      return "The photo could not be sent. Take it again.";
    case "photo-limit":
      return "A visit or report can have at most 5 photos.";
    case "photo-unavailable":
      return "Photos are not set up for your company yet.";
    case "visit-gone":
      return "That visit was no longer there, so it could not be marked done.";
    case "visit-open":
      return "You already had a visit open at this area, so no new one was recorded.";
    case "report-invalid":
      return "The report could not be sent.";
    default:
      return "This could not be sent.";
  }
}

/** What one person's stored queue keeps at `now`; null when it cannot be read. */
function unexpired(text: string | null, now: Date): WorkJobOf[] | null {
  try {
    const parsed: unknown = JSON.parse(text ?? "[]");
    if (!Array.isArray(parsed)) {
      return null;
    }
    return parsed
      .filter(
        (job): job is WorkJobOf =>
          typeof job === "object" && job !== null && !isWorkJobExpired(job, now)
      )
      .map((job) =>
        // Stored by a clock that ran ahead: its time starts now, or it would outlive it.
        Date.parse(job.storedAt) > now.getTime()
          ? { ...job, storedAt: now.toISOString() }
          : job
      );
  } catch {
    return null;
  }
}

/** The jobs of one stored queue that waited too long. */
const unsentIn = (ownerId: string, now: Date, storage: Storage): WorkJobOf[] =>
  workStore(ownerId, storage)
    .load()
    .filter((job) => job.status === "pending" && isWorkJobExpired(job, now));

const blobOf = (job: WorkJobOf): string | undefined =>
  job.payload?.type === "photo" ? job.payload.blobId : undefined;

/**
 * Drops the expired jobs of every person from this phone, with their photos, when the
 * app is opened: 12 hours for waiting work, 24 for refused. Nobody else can open or
 * send it, and it must not sit on a shared phone for good. A queue that cannot be read
 * goes at once. Unexpired jobs stay for their owner. What still waited is noted for
 * its owner (`recordDropped`). `shownAgain`: the app was not started, only shown; the
 * open queue has then dropped its own, and may be sending the rest. A start also drops photos
 * that no job names; not on a return to the app, when one may just be on its way in.
 */
export function purgeExpiredWork(
  now: Date,
  storage = localStorageOrNull(),
  photos: PhotoStore = indexedDbPhotos,
  shownAgain?: { readonly open: string | null }
): void {
  if (!storage) {
    return;
  }
  const dropped: WorkJobOf[] = [];
  try {
    const owners = ownersIn(storage).filter((id) => id !== shownAgain?.open);
    const referenced = new Set<string>();
    for (const ownerId of owners) {
      const key = `${STORAGE_PREFIX}${ownerId}`;
      const text = storage.getItem(key);
      dropped.push(...unsentIn(ownerId, now, storage));
      const kept = unexpired(text, now) ?? [];
      const blobs = kept.flatMap((job) => blobOf(job) ?? []);
      for (const id of blobs) {
        referenced.add(id);
      }
      if (kept.length === 0) {
        storage.removeItem(key);
      } else if (JSON.stringify(kept) !== text) {
        storage.setItem(key, JSON.stringify(kept));
      }
      for (const id of blobsIn(text)) {
        if (!blobs.includes(id)) {
          void photos.remove(id).catch(() => undefined);
        }
      }
    }
    recordDropped(dropped, storage);
    sweepDropped(storage);
    if (!shownAgain) {
      void purgeUnreferencedPhotos(photos, referenced).catch(() => undefined);
    }
  } catch {
    // A phone that refuses storage has nothing stored to drop.
  }
}

/** For the outbox's `onExpired`: their photos go too, and their owner is told. */
function jobsExpired(
  jobs: readonly WorkJobOf[],
  photos: PhotoStore = indexedDbPhotos
): void {
  recordDropped(
    jobs.filter((job) => job.status === "pending"),
    localStorageOrNull()
  );
  for (const id of jobs.flatMap((job) => blobOf(job) ?? [])) {
    void photos.remove(id).catch(() => undefined);
  }
}

/** The photos a stored queue names, expired or not. */
function blobsIn(text: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(parsed)
      ? parsed.flatMap((job: WorkJobOf | null) => (job && blobOf(job)) ?? [])
      : [];
  } catch {
    return []; // Its photos go at the next start, when no job names them.
  }
}
