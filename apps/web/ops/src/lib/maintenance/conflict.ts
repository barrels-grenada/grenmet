import "server-only";

import type { ActionResult } from "@/lib/actions";
import type { OpsApiError } from "@/lib/api";
import type { WorkReader } from "@/lib/maintenance/data";
import {
  hasScheduleState,
  SCHEDULE_RELOAD,
} from "@/lib/maintenance/schedule-state";
import { refusal } from "@/lib/org-calls";
import { shortDay } from "@/lib/report-format";

const current = (label: string, text: string) => ({ label, text });

export async function conflictSnapshot(
  api: WorkReader,
  kind: string,
  id: string,
  body: unknown,
  error: OpsApiError
): Promise<ActionResult> {
  const { version, step } = body as { version: number; step?: string };
  try {
    if (kind === "assets") {
      const asset = await api.asset(id);
      if (asset.version === version)
        return refusal(error, "The asset could not be changed.");
      return {
        kind: "conflict",
        message:
          "The asset changed after you opened it. Compare the current values with your edit.",
        again: {
          seen: String(asset.version),
          now: [
            current("Name", asset.name),
            current("Kind", asset.kind),
            current("Place", asset.place),
            current("State", asset.in_service ? "In service" : "Retired"),
            current("Note", asset.note || "Empty"),
          ],
        },
      };
    }
    const schedule = await api.schedule(id);
    if (!hasScheduleState(schedule))
      return { kind: "conflict", message: SCHEDULE_RELOAD };
    if (schedule.version === version && !schedule.ended)
      return refusal(error, "The schedule could not be changed.");
    const state = schedule.active ? "Active" : "Paused";
    return {
      kind: "conflict",
      message: schedule.ended
        ? "This schedule has ended. Your changes were kept on this page."
        : "The schedule changed after you opened it. Read the current values before continuing.",
      again: {
        seen:
          step === "edit" && !schedule.ended
            ? String(schedule.version)
            : undefined,
        now: [
          current("Asset", schedule.asset_id ?? "No asset"),
          current("Template", schedule.template_id),
          current("Place", schedule.place ?? "No place"),
          current("First due", shortDay(schedule.first_due)),
          current("Repeat every", `${schedule.every} ${schedule.unit}`),
          current("Next due", shortDay(schedule.next_due)),
          current("State", schedule.ended ? "Ended" : state),
        ],
      },
    };
  } catch {
    return {
      kind: "conflict",
      message:
        "The change was refused. Could not read the current record. Your fields are still here.",
    };
  }
}
