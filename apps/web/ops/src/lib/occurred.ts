import { z } from "zod";
import { toLocalInput } from "@/lib/log-day";

/** A person's clock may run a little ahead of the server's. */
const AHEAD_MS = 5 * 60 * 1000;
/** Longer ago is a slip in the year, and an entry in a locked log stays as it is. */
const BACK_MS = 366 * 24 * 60 * 60 * 1000;
const SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u;

/** A `datetime-local` value as an instant (Grenada, UTC-4 all year), or null. */
function instant(typed: string): string | null {
  if (!SHAPE.test(typed)) return null;
  const at = new Date(`${typed}:00-04:00`);
  // The second test refuses rolled-over days such as 30 February.
  return Number.isFinite(at.getTime()) && toLocalInput(at) === typed
    ? at.toISOString()
    : null;
}

function implausible(ahead: number): string | null {
  if (ahead > AHEAD_MS) {
    return "That time is in the future. Check the date and the time.";
  }
  return ahead < -BACK_MS
    ? "That time is more than a year ago. Check the year."
    : null;
}

/**
 * When something happened, typed as Grenada time. Empty stays undefined, and
 * then the API records the moment it was sent. A time ahead, or over a year back, is refused.
 */
export const occurredField = z
  .string()
  .trim()
  .optional()
  .transform((typed, ctx) => {
    if (!typed) return;
    const at = instant(typed);
    const message = at
      ? implausible(Date.parse(at) - Date.now())
      : "Give both the date and the time.";
    if (at && !message) return at;
    ctx.addIssue({ code: "custom", message: message ?? "" });
    return z.NEVER;
  });

/** A time that must be given: when a typed weather report was observed. */
export const observedField = occurredField.refine(
  (at) => at !== undefined,
  "Give the time of the observation."
);

/** The same value in words, for the line that says what was recorded. */
export function occurredWords(typed: unknown): string | null {
  const at = typeof typed === "string" ? instant(typed) : null;
  return (
    at &&
    new Date(at).toLocaleString("en-GB", {
      timeZone: "America/Grenada",
      dateStyle: "medium",
      timeStyle: "short",
    })
  );
}
