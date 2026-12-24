import "server-only";

import type { HandoverLine } from "@barrelsgd/api-client";
import { handoverLines } from "@/lib/shift/handover";
import type { Reading, ShiftWindow } from "@/lib/shift/shift-status";
import { daysToRead, shiftStatus } from "@/lib/shift/shift-status";
import { linesOf, startText } from "../_components/alerts-panel";
import { loadAlerts } from "../_components/home-loaders";
import {
  loadAerodromeWarnings,
  loadShiftMetar,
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

/** What the system says about one shift, read now. */
export async function fillIn(
  shift: ShiftWindow,
  now: Date
): Promise<HandoverLine[]> {
  const [records, alerts, aerodromeWarnings, metar] = await Promise.all([
    loadShiftRecords(daysToRead([shift])),
    readAlerts(now),
    loadAerodromeWarnings(),
    loadShiftMetar(now),
  ]);
  return handoverLines(
    shiftStatus(shift, records, now),
    { aerodromeWarnings, alerts, metar, records },
    now
  );
}
