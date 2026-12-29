import type { DraftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { draftKeys, draftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { grenadaToday } from "@/lib/money";
import { browserLocalStorage } from "@/lib/session";
import { VAN_APP } from "@/lib/van-api";

// What the driver typed and has not sent (packages/pwa-kit/src/lib/draft.ts). It is
// never sent by itself: Save sends it, with the id it was first sent under.

/** One product the driver changed. A null price uses the saved list price. */
export interface DraftLine {
  readonly listPriceMinor?: number;
  readonly name?: string;
  readonly priceText: string | null;
  readonly productId: string;
  readonly quantity: number;
}

/** A stop as typed, and what is needed to send the same visit again. */
export interface StopDraft {
  readonly arrivedAt: string;
  readonly cashText: string;
  /** The entry as last sent, whose answer never came. */
  readonly lastSent: string | null;
  readonly lines: readonly DraftLine[];
  readonly note: string;
  readonly reason: string;
  readonly runDate?: string;
  readonly skipping: boolean;
  readonly stopLabel?: string;
  readonly visitId: string;
}

/** A new route as typed. */
export interface RouteDraft {
  readonly key: string;
  readonly name: string;
  readonly stopsText: string;
}

const isText = (value: unknown) => typeof value === "string";
const isTextOrNull = (value: unknown) => value === null || isText(value);

function isLine(value: unknown): value is DraftLine {
  const line = value as Partial<DraftLine> | null;
  return (
    isText(line?.productId) &&
    (line.name === undefined || isText(line.name)) &&
    (line.listPriceMinor === undefined ||
      (Number.isSafeInteger(line.listPriceMinor) &&
        line.listPriceMinor >= 0)) &&
    isTextOrNull(line?.priceText) &&
    Number.isInteger(line?.quantity) &&
    Number(line?.quantity) >= 0
  );
}

export function parseStop(value: unknown): StopDraft | null {
  const row = value as Partial<StopDraft> | null;
  const usable =
    [row?.arrivedAt, row?.cashText, row?.note, row?.reason, row?.visitId].every(
      isText
    ) &&
    isTextOrNull(row?.lastSent) &&
    (row.runDate === undefined || isText(row.runDate)) &&
    (row.stopLabel === undefined || isText(row.stopLabel)) &&
    typeof row?.skipping === "boolean" &&
    Array.isArray(row.lines) &&
    row.lines.every(isLine);
  return usable ? (row as StopDraft) : null;
}

export function parseRoute(value: unknown): RouteDraft | null {
  const row = value as Partial<RouteDraft> | null;
  return [row?.key, row?.name, row?.stopsText].every(isText)
    ? (row as RouteDraft)
    : null;
}

export interface DatedStop {
  readonly label: string;
  readonly runDate: string;
  readonly runId: string;
  readonly stopId: string;
}

function draftRunDate(kept: StopDraft): string | null {
  if (kept.runDate) {
    return kept.runDate;
  }
  const arrived = new Date(kept.arrivedAt);
  return Number.isNaN(arrived.getTime()) ? null : grenadaToday(arrived);
}

export interface Drafts {
  /** Whether this person left anything unfinished on this phone. */
  readonly any: () => boolean;
  readonly earlierStops: (
    today: string,
    todayRunIds: ReadonlySet<string>
  ) => DatedStop[];
  readonly route: DraftSlot<RouteDraft>;
  readonly stop: (runId: string, stopId: string) => DraftSlot<StopDraft>;
  /** Whether anything is typed for this stop and not saved. */
  readonly typed: (runId: string, stopId: string) => boolean;
}

export function draftsOf(userId: string | null, businessId: string): Drafts {
  const storage = browserLocalStorage();
  const stops = new Map<string, DraftSlot<StopDraft>>();
  const drafts: Drafts = {
    any: () => draftKeys(storage, VAN_APP, userId ?? undefined).length > 0,
    earlierStops(today, todayRunIds) {
      if (userId === null) {
        return [];
      }
      const prefix = `${VAN_APP}.draft.${userId}.${businessId}.`;
      const earlier: DatedStop[] = [];
      for (const key of draftKeys(storage, VAN_APP, userId)) {
        if (!key.startsWith(prefix)) {
          continue;
        }
        const [runId, stopId] = key.slice(prefix.length).split(".");
        if (!(runId && stopId) || todayRunIds.has(runId)) {
          continue;
        }
        const kept = drafts.stop(runId, stopId).read();
        if (!kept) {
          continue;
        }
        const runDate = draftRunDate(kept);
        if (runDate !== null && runDate < today) {
          earlier.push({
            label: kept.stopLabel ?? "stop draft",
            runDate,
            runId,
            stopId,
          });
        }
      }
      return earlier;
    },
    route: draftSlot({
      app: VAN_APP,
      parse: parseRoute,
      scope: `${businessId}.route`,
      storage,
      userId,
    }),
    // The same slot each time: a form keeps its draft for as long as the slot is the same.
    stop(runId, stopId) {
      const scope = `${businessId}.${runId}.${stopId}`;
      const slot =
        stops.get(scope) ??
        draftSlot({ app: VAN_APP, parse: parseStop, scope, storage, userId });
      stops.set(scope, slot);
      return slot;
    },
    typed: (runId, stopId) => drafts.stop(runId, stopId).read() !== null,
  };
  return drafts;
}
