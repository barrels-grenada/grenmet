// The cleaner's day, worked out from what the server listed and what still waits
// on this phone: the areas being cleaned now, those to do, and those done. Pure.
// A due time (`dueAt`) is the server's or is not shown. Nothing here says
// "missed" or "late": this phone cannot know that.

import type {
  CleanerArea,
  CleanerShift,
  CleanerVisit,
} from "@barrelsgd/api-client";
import type { TodayData } from "@/lib/cleaner-api";
import {
  grenadaDates,
  shiftHours,
  shiftIsOn,
  shiftWindow,
} from "@/lib/cleaner-api";
import { labelAreaCode } from "@/lib/label";
import type { PhotoTarget, ScanRef, WorkJobOf } from "@/lib/work-queue";

/** A visit the server knows, or one started without signal and known by its scan. */
export type VisitRef =
  | { readonly kind: "visit"; readonly id: string }
  | ({ readonly kind: "scan" } & ScanRef);

/** An area the cleaner has scanned and not yet marked done. */
export interface Stay {
  readonly areaCode: string;
  readonly areaId: number;
  readonly areaName: string;
  /** False for a visit left open whose area is on no shift on screen. */
  readonly onShift: boolean;
  readonly ref: VisitRef;
  readonly startedAt: string;
}

export interface DoneArea {
  readonly area: CleanerArea;
  readonly completedAt: string | null;
  readonly ref: VisitRef;
}

export interface ShiftDay {
  readonly done: readonly DoneArea[];
  readonly on: boolean;
  readonly shift: CleanerShift;
  /** Not scanned on this shift: by due time, then in the order the server lists them. */
  readonly todo: readonly CleanerArea[];
}

export interface Day {
  readonly shifts: readonly ShiftDay[];
  readonly stays: readonly Stay[];
}

function newest(visits: readonly CleanerVisit[]): CleanerVisit | undefined {
  return visits.reduce<CleanerVisit | undefined>(
    (best, visit) =>
      best === undefined ||
      Date.parse(visit.startedAt) > Date.parse(best.startedAt)
        ? visit
        : best,
    undefined
  );
}

export function stayOf(visit: CleanerVisit, onShift = true): Stay {
  return {
    areaCode: visit.areaCode,
    areaId: visit.areaId,
    areaName: visit.areaName,
    onShift,
    ref: { kind: "visit", id: visit.id },
    startedAt: visit.startedAt,
  };
}

/**
 * Which of two shifts a scan made at `at` belongs to (negative: `a`), as the
 * server chooses (`_nearness` in work/service.py): one that is on, then the one
 * whose own hours hold the scan, then the nearest, then the later start.
 */
function byNearness(a: CleanerShift, b: CleanerShift, at: Date): number {
  const rank = (shift: CleanerShift) => {
    const { end, start } = shiftHours(shift);
    const time = at.getTime();
    return [
      shiftIsOn(shift, at) ? 0 : 1,
      start <= time && time < end ? 0 : 1,
      Math.max(start - time, time - end, 0),
      -start,
    ];
  };
  const other = rank(b);
  const difference = rank(a)
    .map((value, index) => value - (other[index] ?? 0))
    .find((value) => value !== 0);
  return difference ?? (a.id < b.id ? -1 : 1);
}

/**
 * The area a label names, on the shift that a scan made at `at` counts for. Null
 * when no shift there was on: the server refuses such a scan, so it stands on none.
 */
export function areaOfLabel(
  data: TodayData,
  token: string,
  at: Date
): { readonly area: CleanerArea; readonly shiftId: string } | null {
  const code = labelAreaCode(token);
  const [found] = data.shifts
    .filter((shift) => shiftIsOn(shift, at))
    .flatMap((shift) =>
      shift.areas
        .filter((area) => area.code === code)
        .map((area) => ({ area, shift }))
    )
    .sort((a, b) => byNearness(a.shift, b.shift, at));
  return found ? { area: found.area, shiftId: found.shift.id } : null;
}

/**
 * The loaded days without the shifts that say nothing now. Today's stay, and
 * yesterday's or tomorrow's while the API counts them as on (a night shift after
 * midnight, one that starts at midnight just before it), while a visit on them is
 * open, or while a scan made on them waits on this phone.
 */
export function relevantDay(
  data: TodayData,
  jobs: readonly WorkJobOf[],
  now: Date
): TodayData {
  const { today } = grenadaDates(now);
  const kept = new Set(
    data.visits
      .filter((visit) => !visit.completedAt)
      .map((visit) => visit.shiftAssignmentId)
  );
  for (const { place } of placedScans(data, jobs)) {
    kept.add(place.shiftId);
  }
  return {
    shifts: data.shifts.filter(
      (shift) =>
        shift.workDate === today || shiftIsOn(shift, now) || kept.has(shift.id)
    ),
    visits: data.visits,
  };
}

/**
 * The day with what the server answered about one visit. A finished visit stays
 * finished. A visit finished since the list was made has met the area's due time in
 * it, so that time goes: the next one is the server's to say.
 */
export function withVisit(data: TodayData, visit: CleanerVisit): TodayData {
  const known = data.visits.find((item) => item.id === visit.id);
  if (known?.completedAt) {
    return data;
  }
  const met = (shift: CleanerShift): CleanerShift => ({
    ...shift,
    areas: shift.areas.map((area) =>
      area.id === visit.areaId ? { ...area, dueAt: null } : area
    ),
  });
  return {
    shifts: visit.completedAt
      ? data.shifts.map((shift) =>
          shift.id === visit.shiftAssignmentId ? met(shift) : shift
        )
      : data.shifts,
    visits: [visit, ...data.visits.filter((item) => item.id !== visit.id)],
  };
}

export function stayOfScan(area: CleanerArea, scan: ScanRef): Stay {
  return {
    areaCode: area.code,
    areaId: area.id,
    areaName: area.name,
    onShift: true,
    ref: { kind: "scan", ...scan },
    startedAt: scan.scannedAt,
  };
}

/** What this phone has marked done and the server has not heard yet. */
interface DoneHere {
  readonly codes: ReadonlySet<string>;
  readonly scanKeys: ReadonlySet<string>;
  readonly visitIds: ReadonlySet<string>;
}

function doneHere(pending: readonly WorkJobOf[]): DoneHere {
  const codes = new Set<string>();
  const scanKeys = new Set<string>();
  const visitIds = new Set<string>();
  for (const { payload } of pending) {
    if (payload.type === "complete") {
      visitIds.add(payload.visitId);
    } else if (payload.type === "complete-scan") {
      scanKeys.add(payload.scan.key);
      codes.add(labelAreaCode(payload.scan.qrToken) ?? "");
    }
  }
  return { codes, scanKeys, visitIds };
}

function isOpen(visit: CleanerVisit, done: DoneHere): boolean {
  return !(
    visit.completedAt ||
    done.visitIds.has(visit.id) ||
    // Its start has gone out, its "done" has not: still done for the cleaner.
    done.codes.has(visit.areaCode)
  );
}

function placeKey(shiftId: string, areaId: number): string {
  return `${shiftId}:${areaId}`;
}

/** Labels scanned without signal, each on the shift it was scanned on. */
function placedScans(data: TodayData, jobs: readonly WorkJobOf[]) {
  return jobs.flatMap(({ key, payload, status, storedAt }) => {
    if (payload.type !== "scan" || status !== "pending") {
      return [];
    }
    const { qrToken, scannedAt = storedAt } = payload;
    const place = areaOfLabel(data, qrToken, new Date(scannedAt));
    const scan: ScanRef = { key, qrToken, scannedAt };
    return place ? [{ place, scan }] : [];
  });
}

/** Labels scanned without signal, by shift and area. */
function waitingScans(
  data: TodayData,
  pending: readonly WorkJobOf[]
): Map<string, ScanRef> {
  return new Map(
    placedScans(data, pending).map(({ place, scan }) => [
      placeKey(place.shiftId, place.area.id),
      scan,
    ])
  );
}

type AreaState =
  | { readonly name: "todo" }
  | { readonly name: "stay"; readonly stay: Stay }
  | { readonly name: "done"; readonly done: DoneArea };

/** One area on one shift. `visits` are its own, `scan` the one still waiting to send. */
function areaState(
  area: CleanerArea,
  visits: readonly CleanerVisit[],
  scan: ScanRef | undefined,
  done: DoneHere
): AreaState {
  const open = newest(visits.filter((visit) => isOpen(visit, done)));
  if (open) {
    return { name: "stay", stay: stayOf(open) };
  }
  if (scan) {
    return done.scanKeys.has(scan.key)
      ? {
          name: "done",
          done: { area, completedAt: null, ref: { kind: "scan", ...scan } },
        }
      : { name: "stay", stay: stayOfScan(area, scan) };
  }
  const last = newest(visits);
  return last
    ? {
        name: "done",
        done: {
          area,
          completedAt: last.completedAt,
          ref: { kind: "visit", id: last.id },
        },
      }
    : { name: "todo" };
}

/** The time an area's next round is due; an area without one comes last. */
function dueTime(area: CleanerArea): number {
  return area.dueAt ? Date.parse(area.dueAt) : Number.POSITIVE_INFINITY;
}

/** Next shift window or due time that could change the loaded Today screen. */
export function nextTodayChange(
  shifts: readonly CleanerShift[],
  now: Date
): number | null {
  const after = now.getTime();
  let next = Number.POSITIVE_INFINITY;
  for (const shift of shifts) {
    const { closesAt, opensAt } = shiftWindow(shift);
    // The closing instant itself still counts as on.
    for (const time of [opensAt, closesAt + 1, ...shift.areas.map(dueTime)]) {
      if (after < time && time < next) {
        next = time;
      }
    }
  }
  return Number.isFinite(next) ? next : null;
}

function byDueTime(a: CleanerArea, b: CleanerArea): number {
  const [first, second] = [dueTime(a), dueTime(b)];
  // Two areas without a time keep their order (infinity less infinity is no number).
  return first === second ? 0 : first - second;
}

export function dayOf(
  data: TodayData,
  jobs: readonly WorkJobOf[],
  now: Date
): Day {
  const pending = jobs.filter((job) => job.status === "pending");
  const marked = doneHere(pending);
  const scans = waitingScans(data, pending);
  const stays: Stay[] = [];
  const shown = new Set<string>();
  const shifts = data.shifts.map((shift): ShiftDay => {
    const todo: CleanerArea[] = [];
    const done: DoneArea[] = [];
    for (const area of shift.areas) {
      const place = placeKey(shift.id, area.id);
      shown.add(place);
      const visits = data.visits.filter(
        (visit) => placeKey(visit.shiftAssignmentId, visit.areaId) === place
      );
      const state = areaState(area, visits, scans.get(place), marked);
      if (state.name === "stay") {
        stays.push(state.stay);
      } else if (state.name === "done") {
        done.push(state.done);
      } else {
        todo.push(area);
      }
    }
    return {
      done,
      on: shiftIsOn(shift, now),
      shift,
      todo: todo.sort(byDueTime),
    };
  });
  // Open visits whose shift or area is not on screen (left open days ago, or an
  // area taken off the zone) name their own area, so they can still be finished.
  const earlier = data.visits.filter(
    (visit) =>
      isOpen(visit, marked) &&
      !shown.has(placeKey(visit.shiftAssignmentId, visit.areaId))
  );
  return { shifts, stays: [...stays, ...earlier.map((v) => stayOf(v, false))] };
}

export interface NextArea {
  /** It was done on this shift and its next round is coming. */
  readonly again: boolean;
  readonly area: CleanerArea;
  readonly shiftId: string;
}

/**
 * Where to go now, on a shift that is on: a done area whose next round is due
 * already, or the first one not scanned yet, whichever is due first. With every
 * area scanned, the next round to come. "Done" that still waits to send is not
 * judged: the server has not worked out its next round. Where two shifts that are
 * on hold one area, only the shift that a scan made now counts for may send the
 * cleaner there: work on the other one can no longer be met.
 */
export function nextArea(day: Day, now: Date): NextArea | null {
  const on = day.shifts
    .filter((item) => item.on)
    .sort((a, b) => byNearness(a.shift, b.shift, now));
  const shiftOf = new Map<number, string>();
  for (const { shift } of on) {
    for (const area of shift.areas) {
      if (!shiftOf.has(area.id)) {
        shiftOf.set(area.id, shift.id);
      }
    }
  }
  const takesScan = ({ area, shiftId }: NextArea) =>
    shiftOf.get(area.id) === shiftId;
  const todo = on
    .flatMap(({ shift, todo: areas }) =>
      areas.map((area) => ({ again: false, area, shiftId: shift.id }))
    )
    .filter(takesScan);
  const rounds = on
    .flatMap(({ done, shift }) =>
      done
        .filter((item) => item.completedAt && item.area.dueAt)
        .map(({ area }) => ({ again: true, area, shiftId: shift.id }))
    )
    .filter(takesScan);
  const dueNow = rounds.filter(({ area }) => dueTime(area) <= now.getTime());
  const choice = todo.length > 0 ? [...dueNow, ...todo] : rounds;
  return choice.sort((a, b) => byDueTime(a.area, b.area))[0] ?? null;
}

/** Areas a problem can be reported against: those on today's shifts, each once. */
export function reportableAreas(data: TodayData): CleanerArea[] {
  return [
    ...new Map(
      data.shifts
        .flatMap((shift) => shift.areas)
        .map((area) => [area.id, area] as const)
    ).values(),
  ];
}

export function photoTargetOf(ref: VisitRef): PhotoTarget {
  return ref.kind === "visit"
    ? ref
    : {
        kind: "visit-key",
        scan: {
          key: ref.key,
          qrToken: ref.qrToken,
          scannedAt: ref.scannedAt,
        },
      };
}

/**
 * Whether a scan or a "done" at this label's area is still waiting to be sent. A
 * new scan sent before it would open a second visit, and the server would then
 * refuse the first one for good. A visit this phone cannot place counts as here:
 * the scan waits a little longer, and nothing is lost.
 */
export function visitWaitsAt(
  token: string,
  data: TodayData | null,
  jobs: readonly WorkJobOf[]
): boolean {
  const code = labelAreaCode(token);
  return jobs.some(({ payload, status }) => {
    if (status !== "pending") {
      return false;
    }
    if (payload.type === "scan") {
      return labelAreaCode(payload.qrToken) === code;
    }
    if (payload.type === "complete-scan") {
      return labelAreaCode(payload.scan.qrToken) === code;
    }
    if (payload.type === "complete") {
      const visit = data?.visits.find(({ id }) => id === payload.visitId);
      return visit === undefined || visit.areaCode === code;
    }
    return false;
  });
}
