import "server-only";

import type { HandoverLine } from "@barrelsgd/api-client";
import type { HandoverSources } from "@/lib/shift/handover";
import { handoverLines } from "@/lib/shift/handover";
import type { Reading, ShiftWindow } from "@/lib/shift/shift-status";
import { daysToRead, shiftStatus } from "@/lib/shift/shift-status";
import { linesOf, startText } from "../_components/alerts-panel";
import { loadAlerts, loadLatestMetar } from "../_components/home-loaders";
import { pickLatestMetar } from "../_components/latest-metar";
import { AERODROME } from "../_components/next-issues";
import {
  loadAerodromeWarnings,
  loadShiftRecords,
} from "../_components/shift-loaders";

/** The public warnings as sentences: headline, level and what is to come. */
async function readAlerts(now: Date): Promise<Reading<string[]>> {
  const alerts = await loadAlerts();
  if (!alerts.ok) {
    return { message: "The public warnings could not be read.", ok: false };
  }
  return {
    data: linesOf(alerts.data.data, now.getTime()).map((line) =>
      [
        line.info?.headline ?? line.alert.identifier,
        line.info?.severity,
        startText(line),
      ]
        .filter(Boolean)
        .join(". ")
    ),
    ok: true,
  };
}

async function readMetar(now: Date): Promise<HandoverSources["metar"]> {
  const rows = await loadLatestMetar();
  return rows.ok
    ? { data: pickLatestMetar(rows.data, AERODROME, now), ok: true }
    : rows;
}

/** What the system says about one shift, read now. */
export async function fillIn(
  shift: ShiftWindow,
  now: Date
): Promise<HandoverLine[]> {
  const [records, alerts, aerodromeWarnings, metar] = await Promise.all([
    loadShiftRecords(daysToRead([shift])),
    readAlerts(now),
    loadAerodromeWarnings(),
    readMetar(now),
  ]);
  return handoverLines(
    shiftStatus(shift, records, now),
    { aerodromeWarnings, alerts, metar, records },
    now
  );
}
