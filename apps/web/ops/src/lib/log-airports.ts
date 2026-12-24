import "server-only";
import type { OpsLogPublic } from "@barrelsgd/api-client";
import { opsLogPublicSchema, opslogUpdateLog } from "@barrelsgd/api-client";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { failure, loadFailure, membershipFor } from "@/lib/actions";
import { listLogs, OpsApiError, orgRequest, safeId } from "@/lib/api";
import { airportName } from "@/lib/report-format";

/** Which airport each ops log is about (#1873): its entries stand in that report. */

const CODES = ["TGPY", "TGPZ"];

const airport = z
  .union([z.literal(""), z.string().regex(/^[A-Z]{4}$/u, "Choose an airport")])
  .transform((v) => v || null);

/** `seen` is the airport the page showed, so a stale page changes nothing. */
export const logAirportSchema = z.object({
  airport,
  seen: airport,
  confirmed: z.literal("yes", "Tick the box to confirm the airport first."),
});
export type LogAirport = z.output<typeof logAirportSchema>;

/** The choices for one log; null is "not named". Its own airport is always one. */
export function airportChoices(current: string | null): (string | null)[] {
  return [null, ...new Set([...CODES, ...(current ? [current] : [])])];
}

const CHANGED =
  "Someone else changed this log since you opened the page. Read the page again.";

/** The rule behind the API's 409, for a notice that cannot name the log. */
export const REPORTED =
  "The airport was not changed. Either a daily report of the log's airport was already sent, and then the log keeps it, or someone else changed the log. The list shows how it stands now.";

function reported(log: OpsLogPublic): string {
  return `“${log.name}” keeps ${airportName(log.airport)}. A daily report of that airport was sent since this log began, and a change would move its days to another report. For another airport, ask an administrator for a new log and to archive this one.`;
}

export async function loadLogAirports(token: string, slug: string) {
  try {
    const membership = await membershipFor(token, slug);
    if (!membership) return { kind: "not-found" } as const;
    const { id, name } = membership.organisation;
    const logs = await listLogs(token, id);
    return {
      kind: "ok",
      organisationName: name,
      data: logs.map((log) => ({
        id: log.id,
        name: log.name,
        airport: log.airport ?? null,
      })),
    } as const;
  } catch (error) {
    return loadFailure(error);
  }
}

export async function setLogAirport(
  token: string,
  slug: string,
  id: string,
  input: Omit<LogAirport, "confirmed">
): Promise<ActionResult> {
  let log: OpsLogPublic | undefined;
  try {
    const path = { log_id: safeId(id) };
    const membership = await membershipFor(token, slug);
    if (!membership) return { kind: "not-found" };
    const orgId = membership.organisation.id;
    log = (await listLogs(token, orgId)).find((row) => row.id === id);
    if (!log || (log.airport ?? null) !== input.seen) {
      return { kind: "conflict", message: CHANGED };
    }
    const saved = await orgRequest(token, orgId, opsLogPublicSchema, (client) =>
      opslogUpdateLog({
        client,
        path,
        body: { airport: input.airport },
      }).unwrap()
    );
    return {
      kind: "ok",
      message: `${saved.name}: ${airportName(saved.airport)}.`,
    };
  } catch (error) {
    if (log && error instanceof OpsApiError && error.status === 409) {
      return { kind: "conflict", message: reported(log) };
    }
    return failure(error);
  }
}
