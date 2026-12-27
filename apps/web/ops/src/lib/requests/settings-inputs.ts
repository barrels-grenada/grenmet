import type { RequestKind, RequestSettingsPublic } from "@barrelsgd/api-client";
import { z } from "zod";
import { STALE_FORM, writer } from "@/lib/once";
import { KINDS } from "@/lib/requests/words";

/** The settings of the requests (#1892). The limits are those of FastAPI. */

export const MIN_DAYS = 90;
export const MAX_DAYS = 730;
const MAX_NAMES = 30;
const ALL_KINDS = Object.keys(KINDS) as RequestKind[];

/** One tick for each form, with a name of its own: a form keeps one value for a name. */
export const tickOf = (kind: RequestKind) => `open_${kind}`;

/** The settings as one line, to see whether somebody changed them meanwhile. */
export function settingsPrint(
  settings: Omit<RequestSettingsPublic, "can_change">
): string {
  const { airports, open_kinds, retention_days, teams } = settings;
  return JSON.stringify([
    [...open_kinds].sort(),
    airports,
    teams,
    retention_days,
  ]);
}

/** One name on each line; empty lines do not count. */
const names = (what: string) =>
  z
    .string()
    .max(5000, `That is too long for a list of ${what}`)
    .transform((text) =>
      text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    )
    .pipe(
      z
        .array(
          z
            .string()
            .min(2, `Each of the ${what} needs at least 2 characters`)
            .max(80, `Keep each of the ${what} to 80 characters`)
        )
        .max(MAX_NAMES, `List at most ${MAX_NAMES} ${what}`)
        .refine((all) => new Set(all).size === all.length, {
          error: `Two of the ${what} are the same`,
        })
    );

const DAYS = `Give a number of days from ${MIN_DAYS} to ${MAX_DAYS}`;

export const saveSettingsSchema = z
  .object({
    writer,
    airports: names("airports"),
    teams: names("teams"),
    retention_days: z.coerce
      .number(DAYS)
      .int(DAYS)
      .min(MIN_DAYS, DAYS)
      .max(MAX_DAYS, DAYS),
    seen: z.string(STALE_FORM).min(1, STALE_FORM).max(10_000, STALE_FORM),
    staffed: z.literal("1").optional(),
  })
  .loose()
  .transform(
    ({ airports, retention_days, seen, staffed, teams, ...ticks }) => ({
      body: {
        airports,
        open_kinds: ALL_KINDS.filter((kind) => ticks[tickOf(kind)] === "1"),
        retention_days,
        teams,
      },
      seen,
      staffed: staffed === "1",
    })
  );
export type SaveSettings = z.output<typeof saveSettingsSchema>;
