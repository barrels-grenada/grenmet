// What to tell a person about waiting work that got too old and was deleted unsent.
// The phone had said it would send by itself, so this outlives the page: it waits in
// localStorage under the owner's opaque id until they press OK, or for seven days
// after the work was made. Only what the notice says is kept: the kind of work, the
// area and the time, never a report's text or a photo.

import type { WorkJobOf, WorkPayload } from "@/lib/work-queue";

const PREFIX = "janitor.not-sent.";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 7 * DAY_MS;

export interface DroppedWork {
  readonly areaName?: string;
  /** When the work was made, by the phone's clock, ISO 8601. */
  readonly storedAt: string;
  readonly type: WorkPayload["type"];
}

/** What a phone that refuses storage could not keep; it lives as long as the page. */
const unstored = new Map<string, readonly DroppedWork[]>();
const listeners = new Set<() => void>();

const sameWork = (a: DroppedWork, b: DroppedWork) =>
  a.type === b.type && a.areaName === b.areaName && a.storedAt === b.storedAt;

function isDroppedWork(value: unknown): value is DroppedWork {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const row = value as Record<string, unknown>;
  return (
    typeof row.type === "string" &&
    typeof row.storedAt === "string" &&
    (row.areaName === undefined || typeof row.areaName === "string")
  );
}

/** Still worth telling. A time well in the future is a wrong clock, and goes. */
function isCurrent(work: DroppedWork, now: number): boolean {
  const age = now - Date.parse(work.storedAt);
  return age > -DAY_MS && age <= MAX_AGE_MS;
}

function read(ownerId: string, storage: Storage | null): DroppedWork[] {
  const now = Date.now();
  let stored: unknown;
  try {
    stored = JSON.parse(storage?.getItem(PREFIX + ownerId) ?? "[]");
  } catch {
    stored = [];
  }
  const rows = Array.isArray(stored) ? stored.filter(isDroppedWork) : [];
  return [...rows, ...(unstored.get(ownerId) ?? [])].filter((work) =>
    isCurrent(work, now)
  );
}

function write(
  ownerId: string,
  works: readonly DroppedWork[],
  storage: Storage | null
): void {
  unstored.delete(ownerId);
  try {
    if (works.length === 0) {
      storage?.removeItem(PREFIX + ownerId);
    } else if (storage) {
      storage.setItem(PREFIX + ownerId, JSON.stringify(works));
    } else {
      unstored.set(ownerId, works);
    }
  } catch {
    unstored.set(ownerId, works);
  }
}

function tell(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Keeps a notice of these deleted jobs, each for the person who made it. */
export function recordDropped(
  jobs: readonly WorkJobOf[],
  storage: Storage | null
): void {
  if (jobs.length === 0) {
    return;
  }
  for (const ownerId of new Set(jobs.map((job) => job.ownerId))) {
    const works = read(ownerId, storage);
    for (const { ownerId: owner, payload, storedAt } of jobs) {
      const areaName = "areaName" in payload ? payload.areaName : undefined;
      const work = { areaName, storedAt, type: payload.type };
      // Two windows can drop the same job.
      if (owner === ownerId && !works.some((known) => sameWork(known, work))) {
        works.push(work);
      }
    }
    write(ownerId, works, storage);
  }
  tell();
}

/** This person's notices as text, so a screen can compare them; "[]" for none. */
export function droppedText(
  ownerId: string | null,
  storage: Storage | null
): string {
  return JSON.stringify(ownerId === null ? [] : read(ownerId, storage));
}

/** The person has read these. One that came since stays. */
export function forgetDropped(
  ownerId: string,
  seen: readonly DroppedWork[],
  storage: Storage | null
): void {
  const left = read(ownerId, storage).filter(
    (work) => !seen.some((known) => sameWork(known, work))
  );
  write(ownerId, left, storage);
  tell();
}

/** Removes everybody's notices that are too old. */
export function sweepDropped(storage: Storage): void {
  const owners: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith(PREFIX)) {
      owners.push(key.slice(PREFIX.length));
    }
  }
  for (const ownerId of owners) {
    write(ownerId, read(ownerId, storage), storage);
  }
}

/** Hears of new and read notices, also from another window. */
export function onDroppedChange(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
