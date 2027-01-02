import {
  paginatedResponseWorkOrderSchedulePublicSchema,
  workOrderSchedulePublicSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";

// Older servers still return the schedule details. Only treat the state as
// known when both fields needed for safe updates are present.
export const scheduleReadSchema = workOrderSchedulePublicSchema.partial({
  version: true,
  ended: true,
});
export const scheduleListSchema =
  paginatedResponseWorkOrderSchedulePublicSchema.extend({
    data: z.array(scheduleReadSchema),
  });

export type ScheduleRead = z.output<typeof scheduleReadSchema>;

export const SCHEDULE_RELOAD =
  "Schedule state could not be confirmed. Load the schedule again.";

export function hasScheduleState(
  schedule: ScheduleRead
): schedule is z.output<typeof workOrderSchedulePublicSchema> {
  return schedule.version !== undefined && typeof schedule.ended === "boolean";
}
