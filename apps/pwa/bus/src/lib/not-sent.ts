// What to tell a person about waiting work that got too old and was deleted unsent.
// The phone had said it would go out by itself, so this outlives the page: it waits
// in localStorage under the owner's opaque id until they have read it, or for seven
// days after the work was made. It holds the job itself: a stop or a route and times.

import { peopleWith } from "@/lib/phone-store";
import type { BusJob } from "@/lib/work-payload";
import { isWorkPayload } from "@/lib/work-payload";

const PREFIX = "bus.not-sent.";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 7 * DAY_MS;

/** What a phone that refuses storage could not keep; it lives as long as the page. */
const unstored = new Map<string, readonly BusJob[]>();
const listeners = new Set<() => void>();

/** Still worth telling. A time well in the future is a wrong clock, and goes. */
function isCurrent(job: BusJob): boolean {
  const age = Date.now() - Date.parse(job.storedAt);
  return age > -DAY_MS && age <= MAX_AGE_MS;
}

function read(ownerId: string): BusJob[] {
  let stored: unknown;
  try {
    stored = JSON.parse(window.localStorage.getItem(PREFIX + ownerId) ?? "[]");
  } catch {
    stored = [];
  }
  const jobs = (Array.isArray(stored) ? stored : []).filter(
    (job: BusJob | null) =>
      typeof job?.key === "string" &&
      typeof job.storedAt === "string" &&
      isWorkPayload(job.payload)
  );
  return [...jobs, ...(unstored.get(ownerId) ?? [])].filter(isCurrent);
}

function write(ownerId: string, jobs: readonly BusJob[]): void {
  unstored.delete(ownerId);
  try {
    if (jobs.length === 0) {
      window.localStorage.removeItem(PREFIX + ownerId);
    } else {
      window.localStorage.setItem(PREFIX + ownerId, JSON.stringify(jobs));
    }
  } catch {
    unstored.set(ownerId, jobs);
  }
}

function tell(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Keeps a notice of these deleted jobs. One the server refused was sent, and is left out. */
export function keepNotSent(ownerId: string, jobs: readonly BusJob[]): void {
  const known = read(ownerId);
  // Two windows can drop the same job.
  const added = jobs.filter(
    (job) =>
      job.status === "pending" && !known.some(({ key }) => key === job.key)
  );
  if (added.length > 0) {
    write(ownerId, [...known, ...added]);
    tell();
  }
}

/** This person's notices as text, so a screen can compare them; "[]" for none. */
export function notSentText(ownerId: string | null): string {
  return JSON.stringify(ownerId === null ? [] : read(ownerId));
}

/** The person has read these. One that came since stays. */
export function forgetNotSent(ownerId: string, seen: readonly BusJob[]): void {
  write(
    ownerId,
    read(ownerId).filter((job) => !seen.some(({ key }) => key === job.key))
  );
  tell();
}

/** Removes everybody's notices that are too old. */
export function sweepNotSent(): void {
  for (const ownerId of peopleWith(PREFIX)) {
    write(ownerId, read(ownerId));
  }
}

/** Hears of new and read notices, also from another window. */
export function onNotSentChange(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
