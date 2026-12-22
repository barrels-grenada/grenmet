import { FORECAST_ISSUE_TIMES } from "@barrelsgd/gms/products";

/** Grenada is AST, UTC−4 all year. */
const AST_OFFSET_HOURS = 4;

/** "07:00, 12:00 or 18:00", for editor help and comments. */
export const FORECAST_ISSUE_TIMES_TEXT = FORECAST_ISSUE_TIMES.join(
  ", "
).replace(/, (?=[^,]*$)/u, " or ");

/** The next forecast issue time (AST) strictly after `now`. */
export function nextIssueSlot(now: Date = new Date()): Date {
  const local = new Date(now.getTime() - AST_OFFSET_HOURS * 3_600_000);
  for (let day = 0; day < 2; day += 1) {
    for (const time of FORECAST_ISSUE_TIMES) {
      const [hour = 0, minute = 0] = time.split(":").map(Number);
      const slot = new Date(
        Date.UTC(
          local.getUTCFullYear(),
          local.getUTCMonth(),
          local.getUTCDate() + day,
          hour + AST_OFFSET_HOURS,
          minute
        )
      );
      if (slot.getTime() > now.getTime()) return slot;
    }
  }
  throw new Error("unreachable");
}
