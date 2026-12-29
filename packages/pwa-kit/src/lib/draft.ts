import { useEffect } from "react";
import type { CountedWork } from "../components/shared-phone";
import type { SessionStorageLike, SignedIn } from "./phone-session";
import { reportError } from "./report-error";

/*
 * What a person typed and has not sent, kept through a restart of the app.
 *
 * - In localStorage, under the person's id: nobody else on a shared phone sees it.
 * - Never sent by itself and never shown as saved: the person finishes it.
 * - Deleted when it is sent, at that person's sign-out (which first says so) and
 *   when it is older than DRAFT_MAX_AGE_MS.
 * - Without a known person or a storage nothing is kept.
 */

/** One working day. */
export const DRAFT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export interface DraftSlot<T> {
  readonly clear: () => void;
  readonly read: () => T | null;
  readonly write: (value: T) => void;
}

const prefixOf = (app: string) => `${app}.draft.`;

/** The value of a stored text while it is fresh, else undefined. */
function freshValue(text: string | null, now: number): unknown {
  try {
    const row: unknown = JSON.parse(text ?? "null");
    if (typeof row !== "object" || row === null || !("savedAt" in row)) {
      return;
    }
    const age = now - Number(row.savedAt);
    return age >= 0 && age <= DRAFT_MAX_AGE_MS && "value" in row
      ? row.value
      : undefined;
  } catch {
    return undefined;
  }
}

/** One form's draft. `scope` names the form and the record it is about. */
export function draftSlot<T>(options: {
  readonly app: string;
  /** The stored value checked, or null when this version cannot use it. */
  readonly parse: (value: unknown) => T | null;
  readonly scope: string;
  readonly storage: SessionStorageLike | null;
  readonly userId: string | null;
}): DraftSlot<T> {
  const { app, parse, scope, userId } = options;
  const storage = userId === null ? null : options.storage;
  const key = `${prefixOf(app)}${userId}.${scope}`;
  const attempt = <R>(run: () => R): R | null => {
    try {
      return run();
    } catch (error) {
      reportError(error, `${app}-storage`);
      return null;
    }
  };
  return {
    clear: () => {
      attempt(() => storage?.removeItem(key));
    },
    read: () =>
      attempt(() => {
        const value = freshValue(storage?.getItem(key) ?? null, Date.now());
        return value === undefined ? null : parse(value);
      }),
    write: (value) => {
      attempt(() =>
        storage?.setItem(key, JSON.stringify({ savedAt: Date.now(), value }))
      );
    },
  };
}

/** Keeps `value` as it changes; null, for a form with nothing typed, deletes it. */
export function useKeepDraft<T>(slot: DraftSlot<T>, value: T | null): void {
  const text = JSON.stringify(value);
  useEffect(() => {
    const now: T | null = JSON.parse(text);
    if (now === null) {
      slot.clear();
    } else {
      slot.write(now);
    }
  }, [slot, text]);
}

/** The keys of this app's drafts: of one person, or of everybody. */
export function draftKeys(
  storage: SessionStorageLike | null,
  app: string,
  userId?: string
): string[] {
  const listed = storage as Partial<Storage> | null;
  const prefix = `${prefixOf(app)}${userId === undefined ? "" : `${userId}.`}`;
  const keys: string[] = [];
  try {
    for (let index = 0; index < (listed?.length ?? 0); index += 1) {
      const key = listed?.key?.(index);
      if (key?.startsWith(prefix)) {
        keys.push(key);
      }
    }
  } catch (error) {
    reportError(error, `${app}-storage`);
  }
  return keys;
}

/** This person's drafts as the sign-out question counts them. */
export function draftWork(
  storage: SessionStorageLike | null,
  app: string,
  person: SignedIn | null
): CountedWork[] {
  return person
    ? draftKeys(storage, app, person.id).map((key) => ({
        key,
        name: person.email,
        words: "not finished",
      }))
    : [];
}

export function deleteDrafts(
  storage: SessionStorageLike | null,
  keys: readonly string[]
): void {
  try {
    for (const key of keys) {
      storage?.removeItem(key);
    }
  } catch (error) {
    reportError(error, "draft-storage");
  }
}

/** Deletes what is too old or unreadable. Run when the app opens. */
export function sweepDrafts(
  storage: SessionStorageLike | null,
  app: string
): void {
  const now = Date.now();
  deleteDrafts(
    storage,
    draftKeys(storage, app).filter(
      (key) => freshValue(storage?.getItem(key) ?? null, now) === undefined
    )
  );
}
