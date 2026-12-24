// One piece of waiting work, as it is kept on the phone.

import type { WorkJob } from "@barrelsgd/pwa-kit/lib/work-outbox";
import type { Mark } from "@/lib/run-state";
import { isStep } from "@/lib/run-state";

export type WorkPayload =
  | {
      readonly type: "mark";
      readonly mark: Mark;
      /** What the driver reads: "Palm Row", "Start of the 4:10 am run". */
      readonly label: string;
    }
  | {
      readonly type: "check-in";
      readonly day: string;
      readonly label: string;
      readonly madeAt: string;
      readonly stopId: number;
      readonly tripId: number;
    }
  | {
      /** Takes back the check-in on this bus. */
      readonly type: "check-in-undo";
      /** When that check-in was pressed; work kept by an older app does not say. */
      readonly checkInMadeAt?: string;
      readonly day: string;
      readonly label: string;
      readonly madeAt: string;
      readonly tripId: number;
    };

export type BusJob = WorkJob<WorkPayload>;

export function isWorkPayload(value: unknown): value is WorkPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  if (typeof v.label !== "string") {
    return false;
  }
  if (v.type === "mark") {
    const mark = v.mark as Record<string, unknown> | null | undefined;
    return (
      typeof mark === "object" &&
      mark !== null &&
      typeof mark.runId === "number" &&
      typeof mark.madeAt === "string" &&
      ["string", "undefined"].includes(typeof mark.corrects) &&
      isStep(mark.step)
    );
  }
  return (
    ((v.type === "check-in-undo" &&
      ["string", "undefined"].includes(typeof v.checkInMadeAt)) ||
      (v.type === "check-in" && typeof v.stopId === "number")) &&
    typeof v.tripId === "number" &&
    typeof v.day === "string" &&
    typeof v.madeAt === "string"
  );
}
