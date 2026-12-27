/**
 * What a visitor has finished, kept only in their own browser. Keys are
 * lesson addresses ("math-lab/sets"); values are the best result as a
 * percentage. Nothing is sent anywhere, so there are no points or streaks to
 * compare: those need a Barrels account and the API (AGENTS.md).
 */
export type Progress = Readonly<Record<string, number>>;

const STORAGE_KEY = "barrels-learn-progress-v1";
const FULL = 100;

export const EMPTY_PROGRESS: Progress = {};

/** Reads saved text, dropping anything that is not a percentage. */
export function parseProgress(raw: string | null): Progress {
  if (!raw) {
    return EMPTY_PROGRESS;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return EMPTY_PROGRESS;
    }
    return Object.fromEntries(
      Object.entries(value).filter(
        ([, best]) => typeof best === "number" && best >= 0 && best <= FULL
      )
    );
  } catch {
    return EMPTY_PROGRESS;
  }
}

/** A result only ever improves: a worse second try keeps the first one. */
export function withResult(
  progress: Progress,
  key: string,
  percent: number
): Progress {
  return { ...progress, [key]: Math.max(progress[key] ?? 0, percent) };
}

export function withoutResult(progress: Progress, key: string): Progress {
  return Object.fromEntries(
    Object.entries(progress).filter(([saved]) => saved !== key)
  );
}

export function percentOf(correct: number, total: number): number {
  return total === 0 ? 0 : Math.round((correct / total) * FULL);
}

export function isComplete(progress: Progress, key: string): boolean {
  return progress[key] === FULL;
}

const listeners = new Set<() => void>();
let lastRaw: string | null = null;
let lastProgress = EMPTY_PROGRESS;
/**
 * Set while the browser refuses to save (storage blocked or full). It is newer
 * than anything stored, so it is read first; it lasts until reload.
 */
let fallbackRaw: string | null = null;

function readRaw(): string | null {
  if (fallbackRaw !== null) {
    return fallbackRaw;
  }
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** The same object until the saved text changes, as useSyncExternalStore needs. */
export function readProgress(): Progress {
  const raw = readRaw();
  if (raw !== lastRaw) {
    lastRaw = raw;
    lastProgress = parseProgress(raw);
  }
  return lastProgress;
}

export function saveProgress(progress: Progress): void {
  const raw = JSON.stringify(progress);
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
    fallbackRaw = null;
  } catch {
    fallbackRaw = raw;
  }
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeProgress(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
