// What the app keeps on the phone so it opens on an answer without signal: the
// driver's last runs and own marks, the rider's stop, timetable and check-in.
// One key per thing and person, validated on every read, gone on sign-out and
// when somebody else signs in. A phone that refuses storage keeps nothing.

import type { DriverRuns } from "@barrelsgd/api-client";
import {
  driverRunsSchema,
  timetableVersionDetailSchema,
  transportCatalogueSchema,
} from "@barrelsgd/api-client";
import type { Mark } from "@/lib/run-state";
import { isStep } from "@/lib/run-state";
import type { Timetable, Way } from "@/lib/timetable";

const PREFIX = "bus.kept.";

export interface Kept<T> {
  readonly savedAt: string;
  readonly value: T;
}

export interface MyStop {
  readonly id: number;
  readonly name: string;
  /** The account has this choice too, so another phone opens on it. */
  readonly saved: boolean;
}

export interface KeptCheckIn {
  /** Planned end of the ride, when the timetable gives one. */
  readonly arrivesAt: string | null;
  /** The day the bus belongs to; with the trip it names the bus. */
  readonly day: string;
  readonly madeAt: string;
  readonly routeNumber: number;
  readonly tripId: number;
  /** Until when the server takes it back; null before it has answered. */
  readonly undoUntil: string | null;
  readonly way: Way;
}

export interface KeptRoles {
  readonly drives: boolean;
  readonly rides: boolean;
}

interface Shapes {
  "check-in": KeptCheckIn;
  marks: readonly Mark[];
  phone: string;
  roles: KeptRoles;
  runs: DriverRuns;
  stop: MyStop;
  timetable: Timetable;
}

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields | null {
  return typeof value === "object" && value !== null ? (value as Fields) : null;
}

function isMark(value: unknown): value is Mark {
  const mark = fields(value);
  return (
    mark !== null &&
    typeof mark.madeAt === "string" &&
    typeof mark.runId === "number" &&
    isStep(mark.step) &&
    (mark.stopSequence === null || typeof mark.stopSequence === "number")
  );
}

const READ: { [K in keyof Shapes]: (value: unknown) => Shapes[K] | null } = {
  "check-in": (value) => {
    const v = fields(value);
    return v !== null &&
      typeof v.madeAt === "string" &&
      typeof v.day === "string" &&
      typeof v.routeNumber === "number" &&
      typeof v.tripId === "number" &&
      (v.arrivesAt === null || typeof v.arrivesAt === "string") &&
      (v.undoUntil === null || typeof v.undoUntil === "string") &&
      (v.way === "work" || v.way === "home")
      ? (value as KeptCheckIn)
      : null;
  },
  marks: (value) => (Array.isArray(value) ? value.filter(isMark) : null),
  phone: (value) => (typeof value === "string" ? value : null),
  roles: (value) => {
    const v = fields(value);
    return typeof v?.drives === "boolean" && typeof v.rides === "boolean"
      ? { drives: v.drives, rides: v.rides }
      : null;
  },
  runs: (value) => driverRunsSchema.safeParse(value).data ?? null,
  stop: (value) => {
    const v = fields(value);
    return typeof v?.id === "number" && typeof v.name === "string"
      ? { id: v.id, name: v.name, saved: v.saved === true }
      : null;
  },
  timetable: (value) => {
    const v = fields(value);
    const catalogue = transportCatalogueSchema.safeParse(v?.catalogue).data;
    const detail = timetableVersionDetailSchema.safeParse(v?.detail).data;
    return catalogue && detail ? { catalogue, detail } : null;
  },
};

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readKept<K extends keyof Shapes>(
  what: K,
  ownerId: string
): Kept<Shapes[K]> | null {
  try {
    const raw = storage()?.getItem(`${PREFIX}${ownerId}.${what}`);
    const kept = raw ? fields(JSON.parse(raw)) : null;
    if (typeof kept?.savedAt !== "string") {
      return null;
    }
    const value = READ[what](kept.value);
    return value === null ? null : { savedAt: kept.savedAt, value };
  } catch {
    return null;
  }
}

export function keep<K extends keyof Shapes>(
  what: K,
  ownerId: string,
  value: Shapes[K],
  savedAt: string
): void {
  try {
    storage()?.setItem(
      `${PREFIX}${ownerId}.${what}`,
      JSON.stringify({ savedAt, value })
    );
  } catch {
    // Full or refused: the app still works with signal.
  }
}

export function forget(what: keyof Shapes, ownerId: string): void {
  try {
    storage()?.removeItem(`${PREFIX}${ownerId}.${what}`);
  } catch {
    // Nothing is stored where storage is refused.
  }
}

/** Removes every key with the prefix, or everybody's but the keeper's. */
export function wipe(prefix: string, keepOwner?: string): void {
  const store = storage();
  if (!store) {
    return;
  }
  try {
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
    for (const key of keys) {
      if (
        key?.startsWith(prefix) &&
        !(keepOwner && key.startsWith(`${prefix}${keepOwner}`))
      ) {
        store.removeItem(key);
      }
    }
  } catch {
    // Nothing is stored where storage is refused.
  }
}

export function forgetEverything(keepOwner?: string): void {
  wipe(PREFIX, keepOwner);
}
