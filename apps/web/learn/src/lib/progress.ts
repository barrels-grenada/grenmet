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

/** One change to one lesson: a new result, or null to take it away. */
type Change = number | null;

const listeners = new Set<() => void>();
/**
 * Changes the browser refused to save (storage blocked or full). They are
 * laid over whatever is stored, so another tab's newer result is never lost,
 * and tried again with the next save. They last until reload.
 */
const unsaved = new Map<string, Change>();
let lastRaw: string | null = null;
let lastProgress: Progress | null = EMPTY_PROGRESS;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function withUnsaved(stored: Progress): Progress {
  let progress = stored;
  for (const [key, change] of unsaved) {
    progress =
      change === null
        ? withoutResult(progress, key)
        : withResult(progress, key, change);
  }
  return progress;
}

/** The same object until something changes, as useSyncExternalStore needs. */
export function readProgress(): Progress {
  const raw = readRaw();
  if (lastProgress === null || raw !== lastRaw) {
    lastRaw = raw;
    lastProgress = withUnsaved(parseProgress(raw));
  }
  return lastProgress;
}

/**
 * Applies one change to what is stored now, not to what this tab last saw.
 * If that can't be read, nothing is written: it would replace what is there.
 */
function save(key: string, change: Change): void {
  unsaved.set(key, change);
  try {
    const stored = parseProgress(window.localStorage.getItem(STORAGE_KEY));
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(withUnsaved(stored))
    );
    unsaved.clear();
  } catch {
    // Kept in `unsaved`.
  }
  lastProgress = null;
  for (const listener of listeners) {
    listener();
  }
}

/** Keeps the better of this result and any earlier one. */
export function saveResult(key: string, percent: number): void {
  save(key, Math.max(unsaved.get(key) ?? 0, percent));
}

export function removeResult(key: string): void {
  save(key, null);
}

/** A lesson another tab finished since is newer than this tab's unsaved removal. */
function dropOldRemovals({ key, newValue, oldValue }: StorageEvent): void {
  if (key !== STORAGE_KEY) {
    return;
  }
  const before = parseProgress(oldValue);
  for (const lesson of Object.keys(parseProgress(newValue))) {
    if (before[lesson] === undefined && unsaved.get(lesson) === null) {
      unsaved.delete(lesson);
      lastProgress = null;
    }
  }
}

export function subscribeProgress(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    dropOldRemovals(event);
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}
