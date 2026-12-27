// What the app keeps on the phone so it opens on an answer without signal: the
// driver's last runs, the rider's stop, timetable and check-in.
// One key per thing and person, validated on every read, gone on sign-out and
// when somebody else signs in. A phone that refuses storage keeps nothing.

import type { DriverRuns } from "@barrelsgd/api-client";
import {
  cancelledBusSchema,
  driverRunsSchema,
  timetableVersionDetailSchema,
  transportCatalogueSchema,
} from "@barrelsgd/api-client";
import type { KnownCancellation } from "@/lib/rider-answer";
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
  /** When the bus leaves: a new timetable gives the same bus another trip id. */
  readonly departsAt: string;
  readonly madeAt: string;
  readonly routeNumber: number;
  /** The run the server put it on; null until the server has taken it. */
  readonly runId: number | null;
  readonly tripId: number;
  /**
   * Until when the server takes it back. The server gives it with its answer, so
   * null means that nobody has confirmed this check-in.
   */
  readonly undoUntil: string | null;
  readonly way: Way;
}

export interface KeptRoles {
  readonly drives: boolean;
  readonly rides: boolean;
}

interface Shapes {
  cancelled: readonly KnownCancellation[];
  "check-in": KeptCheckIn;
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

const READ: { [K in keyof Shapes]: (value: unknown) => Shapes[K] | null } = {
  "check-in": (value) => {
    const v = fields(value);
    return v !== null &&
      typeof v.madeAt === "string" &&
      typeof v.day === "string" &&
      typeof v.departsAt === "string" &&
      typeof v.routeNumber === "number" &&
      (v.runId === null || typeof v.runId === "number") &&
      typeof v.tripId === "number" &&
      (v.arrivesAt === null || typeof v.arrivesAt === "string") &&
      (v.undoUntil === null || typeof v.undoUntil === "string") &&
      (v.way === "work" || v.way === "home")
      ? (value as KeptCheckIn)
      : null;
  },
  cancelled: (value) =>
    Array.isArray(value)
      ? value.flatMap((item) => {
          const v = fields(item);
          const bus = cancelledBusSchema.safeParse(v?.bus).data;
          return bus && typeof v?.stopId === "number"
            ? [{ bus, stopId: v.stopId }]
            : [];
        })
      : null,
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

/** Everybody who has a key `<prefix><id>` on this phone. */
export function peopleWith(prefix: string): string[] {
  return keysNow()
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
}

function keysNow(): string[] {
  const store = storage();
  try {
    return Array.from({ length: store?.length ?? 0 }, (_, i) =>
      store?.key(i)
    ).filter((key) => typeof key === "string");
  } catch {
    return []; // Nothing is stored where storage is refused.
  }
}

/** Removes everybody's keys with the prefix but the keeper's. */
function wipe(prefix: string, keepOwner: string): void {
  removeKeys(
    (key) => key.startsWith(prefix) && !key.startsWith(`${prefix}${keepOwner}`)
  );
}

/** Removes one person's keys with the prefix. */
export function wipeOf(prefix: string, ownerId: string): void {
  removeKeys((key) => key.startsWith(`${prefix}${ownerId}`));
}

function removeKeys(goes: (key: string) => boolean): void {
  try {
    for (const key of keysNow().filter(goes)) {
      storage()?.removeItem(key);
    }
  } catch {
    // Nothing is stored where storage is refused.
  }
}

/** Somebody signed in: what the phone kept for anybody else goes. */
export function forgetOthers(keepOwner: string): void {
  wipe(PREFIX, keepOwner);
}

/** Somebody signed out: what the phone kept for them goes. */
export function forgetPerson(ownerId: string): void {
  wipeOf(PREFIX, ownerId);
}
