// What the cleaner's phone keeps when there is no signal (ADR-0079, offline
// amendment): a scanned label, a visit to finish, a problem report. They wait in
// the pwa-kit work outbox (localStorage under `janitor.work.<user id>`, so it survives closing the app) and go out once, in
// order, when the connection returns. Photos wait as blobs in IndexedDB
// (`photo-store.ts`) and as `photo` jobs here.

import type { CleanerProblemPropertiesCategoryEnum } from "@barrelsgd/api-client";
import type { WorkJob, WorkResult } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  isWorkJobExpired,
  webStorageWorkStore,
} from "@barrelsgd/pwa-kit/lib/work-outbox";
import { completeVisit, reportProblem, startVisit } from "@/lib/cleaner-api";
import type { PhotoStore } from "@/lib/photo-store";
import { indexedDbPhotos, purgeUnreferencedPhotos } from "@/lib/photo-store";
import { attachPhoto, uploadPhoto } from "@/lib/photo-upload";
import type { Outcome, Problem } from "@/lib/problems";
import type { JanitorSession } from "@/lib/session";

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
      /** The shift was over when it could send, so the server has not taken it. */
      readonly late?: boolean;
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
        (v.late === undefined || typeof v.late === "boolean")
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

async function wipePhotos(photos: PhotoStore, keepOwner?: string) {
  try {
    if (keepOwner === undefined) {
      await photos.clear();
      return;
    }
    for (const photo of await photos.all()) {
      if (photo.ownerId !== keepOwner) {
        await photos.remove(photo.id);
      }
    }
  } catch {
    // No IndexedDB, nothing to wipe.
  }
}

/**
 * Wipes queued jobs on this phone: all of them on sign-out and session end, or
 * everyone's but `keepOwner` when a person signs in (a different person's
 * waiting work is never left behind).
 */
export function clearQueuedWork(
  storage = localStorageOrNull(),
  keepOwner?: string,
  photos: PhotoStore = indexedDbPhotos
): void {
  // Waiting photos go with the jobs (all of them, or everyone's but the keeper's).
  void wipePhotos(photos, keepOwner);
  if (!storage) {
    return;
  }
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (
        key?.startsWith(STORAGE_PREFIX) &&
        key !== `${STORAGE_PREFIX}${keepOwner}`
      ) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      storage.removeItem(key);
    }
  } catch {
    // A phone that refuses storage has nothing stored to wipe.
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

/** "Done" for a visit this phone knows only by its scan: ask for its id, then finish it. */
async function finishScannedVisit(
  session: JanitorSession,
  scan: ScanRef
): Promise<WorkResult<WorkPayload>> {
  const visit = await startVisit(session, scan);
  if (!visit.ok) {
    return decide(visit.problem, SCAN_REFUSALS);
  }
  const outcome = await completeVisit(session, visit.value.id);
  return outcome.ok
    ? { outcome: "sent" }
    : decide(outcome.problem, DONE_REFUSALS);
}

/**
 * Sends one job as the signed-in cleaner. A label that is not recognised, an
 * area off the shift and a refused report are final; no connection, a busy
 * server and an ended session are tried again (an ended session wipes the queue).
 * A scan whose key the server knows returns the first visit (sent); an open
 * visit from another start is a refusal the cleaner reads.
 */
export function workSender(
  session: JanitorSession,
  photos: PhotoStore = indexedDbPhotos
) {
  return async (job: WorkJobOf): Promise<WorkResult<WorkPayload>> => {
    const { payload } = job;
    if (payload.type === "scan") {
      // The job's key matches a start whose answer was lost, exactly.
      const outcome = await startVisit(session, {
        key: job.key,
        qrToken: payload.qrToken,
        scannedAt: payload.scannedAt ?? job.storedAt,
      });
      return outcome.ok
        ? { outcome: "sent" }
        : decide(outcome.problem, SCAN_REFUSALS);
    }
    if (payload.type === "complete") {
      const outcome = await completeVisit(session, payload.visitId);
      return outcome.ok
        ? { outcome: "sent" }
        : decide(outcome.problem, DONE_REFUSALS);
    }
    if (payload.type === "complete-scan") {
      return await finishScannedVisit(session, payload.scan);
    }
    if (payload.type === "photo") {
      return await sendPhoto(session, photos, payload, new Date());
    }
    return await sendReport(session, payload, job, new Date());
  };
}

type ReportPayload = Extract<WorkPayload, { type: "report" }>;

const LATE_RETRY_MS = 15 * 60 * 1000;
/** Before the outbox drops waiting work (12 h), a late report becomes a refusal the cleaner reads. */
const LATE_REPORT_LIMIT_MS = 11 * 60 * 60 * 1000;

/**
 * Sends one report. The API takes a report only while the shift is on and has no
 * field yet for when it was made (a scan has `scannedAt`), so one that waited too
 * long is refused. It stays on the phone, says so, holds nothing up and is tried
 * again.
 */
async function sendReport(
  session: JanitorSession,
  payload: ReportPayload,
  job: WorkJobOf,
  now: Date
): Promise<WorkResult<WorkPayload>> {
  const outcome = await reportProblem(session, {
    areaId: payload.areaId,
    category: payload.category,
    description: payload.description,
    idempotencyKey: job.key,
  });
  if (outcome.ok) {
    return { outcome: "sent" };
  }
  if (outcome.problem.kind !== "not-on-shift") {
    return decide(outcome.problem, ["report-invalid", "forbidden"]);
  }
  if (now.getTime() - Date.parse(job.storedAt) > LATE_REPORT_LIMIT_MS) {
    return { outcome: "rejected", code: "report-late" };
  }
  return {
    outcome: "skip",
    payload: { ...payload, late: true },
    retryAfterMs: LATE_RETRY_MS,
  };
}

/** Late reports and their photos: kept here, and not "sends by itself". */
export function heldJobs(jobs: readonly WorkJobOf[]): WorkJobOf[] {
  const late = new Set(
    jobs
      .filter(({ payload }) => payload.type === "report" && payload.late)
      .map(({ key }) => key)
  );
  return jobs.filter(
    ({ key, payload, status }) =>
      status === "pending" &&
      (late.has(key) ||
        (payload.type === "photo" &&
          payload.target.kind === "problem-key" &&
          late.has(payload.target.key)))
  );
}

type PhotoPayload = Extract<WorkPayload, { type: "photo" }>;

const PHOTO_REFUSALS: readonly Problem["kind"][] = [
  "photo-refused",
  "photo-unavailable",
  "photo-limit",
  "forbidden",
  "not-on-shift",
  "report-invalid",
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
  session: JanitorSession,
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
  session: JanitorSession,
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
  if (
    !record.ok &&
    payload.target.kind === "problem-key" &&
    record.problem.kind === "not-on-shift"
  ) {
    // Its report is late and stays on the phone; so does the photo.
    return { outcome: "skip", retryAfterMs: LATE_RETRY_MS };
  }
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
export function jobLabel(payload: WorkPayload): string {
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
    case "report-late":
      return "Your shift was over before this could send. Tell your supervisor.";
    case "not-on-shift":
      return "The area was not on your shift when this was sent.";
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

/**
 * Drops expired jobs of every person from this phone and any key left empty, at
 * app start, so waiting work (area names, descriptions, label tokens) does not
 * sit on a shared phone for good. Unexpired jobs stay for their owner.
 */
export function purgeExpiredWork(
  now: Date,
  storage = localStorageOrNull(),
  photos: PhotoStore = indexedDbPhotos
): void {
  if (!storage) {
    return;
  }
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(STORAGE_PREFIX)) {
        keys.push(key);
      }
    }
    const referenced = new Set<string>();
    for (const key of keys) {
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? "[]");
      const kept = Array.isArray(parsed)
        ? parsed.filter(
            (job) =>
              typeof job === "object" &&
              job !== null &&
              !isWorkJobExpired(job as WorkJobOf, now)
          )
        : [];
      for (const job of kept) {
        const blobId = (job as { payload?: { blobId?: unknown } }).payload
          ?.blobId;
        if (typeof blobId === "string") {
          referenced.add(blobId);
        }
      }
      if (kept.length === 0) {
        storage.removeItem(key);
      } else if (kept.length !== (parsed as unknown[]).length) {
        storage.setItem(key, JSON.stringify(kept));
      }
    }
    // Bytes of a job that has expired or been dismissed are not kept.
    void purgeUnreferencedPhotos(photos, referenced).catch(() => undefined);
  } catch {
    // An unreadable key is wiped with the next sign-out.
  }
}
