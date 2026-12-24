// Putting a photo on the phone's waiting list: shrink it, check there is room, keep
// the bytes in IndexedDB and add a `photo` job. The job sends it (work-queue.ts).

import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import type { PhotoStore } from "@/lib/photo-store";
import { hasRoomFor, MAX_PHOTOS_PER_RECORD } from "@/lib/photo-store";
import type { PhotoSetup } from "@/lib/photo-upload";
import { preparePhoto } from "@/lib/photo-upload";
import type { PhotoTarget, WorkPayload } from "@/lib/work-queue";

export const PHOTO_MESSAGES = {
  full: "Photo storage on this phone is full. Wait for signal so the waiting photos can send, then add more.",
  limit: "A visit or report can have at most 5 photos.",
  unusable: "That photo could not be used. Take it again.",
  unkept: "This phone could not keep the photo. Take it again with signal.",
} as const;

export interface PhotoQueueDeps {
  readonly organisationId: string;
  readonly ownerId: string;
  readonly queue: WorkOutbox<WorkPayload>;
  readonly store: PhotoStore;
}

function sameTarget(a: PhotoTarget, b: PhotoTarget): boolean {
  if (a.kind === "problem-key" && b.kind === "problem-key") {
    return a.key === b.key;
  }
  if (a.kind === "visit-key" && b.kind === "visit-key") {
    return a.scan.key === b.scan.key;
  }
  return a.kind === b.kind && "id" in a && "id" in b && a.id === b.id;
}

/** How many photos already wait for this visit or report. */
export function waitingPhotos(
  queue: WorkOutbox<WorkPayload>,
  target: PhotoTarget
): number {
  return queue
    .list()
    .filter(
      (job) =>
        job.status === "pending" &&
        job.payload.type === "photo" &&
        sameTarget(job.payload.target, target)
    ).length;
}

/** Keeps one photo for sending. Returns the sentence to show when it could not be kept. */
export async function queuePhoto(
  deps: PhotoQueueDeps,
  file: Blob,
  areaName: string,
  target: PhotoTarget
): Promise<string | null> {
  if (waitingPhotos(deps.queue, target) >= MAX_PHOTOS_PER_RECORD) {
    return PHOTO_MESSAGES.limit;
  }
  const blob = await preparePhoto(file);
  if (blob === null) {
    return PHOTO_MESSAGES.unusable;
  }
  if (!(await hasRoomFor(deps.store, blob.size).catch(() => false))) {
    return PHOTO_MESSAGES.full;
  }
  if (deps.queue.isClosed()) {
    // Signed out while the photo was being prepared: keep nothing.
    return null;
  }
  const blobId = crypto.randomUUID();
  try {
    await deps.store.put({
      blob,
      id: blobId,
      ownerId: deps.ownerId,
      storedAt: new Date().toISOString(),
    });
  } catch {
    return PHOTO_MESSAGES.unkept;
  }
  await deps.queue.enqueue("photo", {
    type: "photo",
    areaName,
    blobId,
    organisationId: deps.organisationId,
    target,
  });
  if (deps.queue.isClosed()) {
    // The wipe ran between the put and the job: the bytes must not outlive it.
    await deps.store.remove(blobId).catch(() => undefined);
  }
  return null;
}

/** The deps to keep photos with, or null when photos are not set up or nobody is signed in. */
export function photoDepsFor(
  queue: WorkOutbox<WorkPayload> | null | undefined,
  ownerId: string | null | undefined,
  setup: PhotoSetup | null,
  store: PhotoStore
): PhotoQueueDeps | null {
  if (!(queue && ownerId && setup?.ready && setup.organisationId)) {
    return null;
  }
  return { organisationId: setup.organisationId, ownerId, queue, store };
}

/** Keeps several photos for one record; stops at, and returns, the first refusal. */
export async function queuePhotos(
  deps: PhotoQueueDeps | null,
  files: readonly Blob[],
  areaName: string,
  target: PhotoTarget
): Promise<string | null> {
  if (!deps) {
    return null;
  }
  for (const file of files) {
    const refused = await queuePhoto(deps, file, areaName, target);
    if (refused) {
      return refused;
    }
  }
  return null;
}
