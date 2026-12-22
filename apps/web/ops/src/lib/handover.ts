import "server-only";

import type {
  OpsLogHandoverPublic,
  OpsLogHandoverSummary,
} from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import {
  failure,
  loadFailure,
  membershipFor,
  organisationId,
} from "@/lib/actions";
import {
  acknowledgeHandover,
  createHandover,
  getHandover,
  getHandoverPdf,
  listHandovers,
  listLogs,
  OpsApiError,
  setLogEntryFollowUp,
} from "@/lib/api";

/** What a 409 means for each handover write; shared with the pages' notices. */
export const HANDOVER_CONFLICTS = {
  followUp:
    "That could not be changed: the log is archived, or it is not an open item.",
  create: "That log is archived, so it takes no handovers.",
  acknowledge:
    "Already acknowledged, or it is your own handover: someone else has to take over.",
};

async function write(
  accessToken: string,
  slug: string,
  conflict: string,
  run: (orgId: string) => Promise<string>
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return { kind: "not-found" };
    return { kind: "ok", message: await run(orgId) };
  } catch (error) {
    const result = failure(error);
    return result.kind === "conflict"
      ? { kind: "conflict", message: conflict }
      : result;
  }
}

export function changeFollowUp(
  accessToken: string,
  slug: string,
  entryId: string,
  change: "open" | "close"
) {
  return write(
    accessToken,
    slug,
    HANDOVER_CONFLICTS.followUp,
    async (orgId) => {
      await setLogEntryFollowUp(accessToken, orgId, entryId, change === "open");
      return change === "open" ? "Marked as an open item." : "Item closed.";
    }
  );
}

export function handOver(
  accessToken: string,
  slug: string,
  logId: string,
  input: { from: string; to: string; note?: string }
) {
  return write(accessToken, slug, HANDOVER_CONFLICTS.create, async (orgId) => {
    await createHandover(accessToken, orgId, logId, {
      period_from: input.from,
      period_to: input.to,
      ...(input.note ? { note: input.note } : {}),
    });
    return "Handover made.";
  });
}

export function takeOver(
  accessToken: string,
  slug: string,
  handoverId: string
) {
  return write(
    accessToken,
    slug,
    HANDOVER_CONFLICTS.acknowledge,
    async (orgId) => {
      await acknowledgeHandover(accessToken, orgId, handoverId);
      return "Handover acknowledged.";
    }
  );
}

type Refusal =
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "no-access" }
  | { kind: "unavailable" };

export type HandoverListLoad =
  | {
      kind: "ok";
      organisationName: string;
      logs: { id: string; name: string }[];
      logId: string | null;
      handovers: OpsLogHandoverSummary[];
    }
  | Refusal;

export type HandoverLoad =
  | {
      kind: "ok";
      organisationName: string;
      handover: OpsLogHandoverPublic;
    }
  | Refusal;

/** The open logs and one log's handovers (the first log when none is named). */
export async function loadHandoverList(
  accessToken: string,
  slug: string,
  logId?: string
): Promise<HandoverListLoad> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" };
    const orgId = membership.organisation.id;
    const logs = (await listLogs(accessToken, orgId))
      .filter((l) => !l.archived_at)
      .map((l) => ({ id: l.id, name: l.name }));
    const log = logs.find((l) => l.id === logId) ?? logs[0];
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      logs,
      logId: log?.id ?? null,
      handovers: log ? await listHandovers(accessToken, orgId, log.id) : [],
    };
  } catch (error) {
    return loadFailure(error);
  }
}

export async function loadHandover(
  accessToken: string,
  slug: string,
  handoverId: string
): Promise<HandoverLoad> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" };
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      handover: await getHandover(
        accessToken,
        membership.organisation.id,
        handoverId
      ),
    };
  } catch (error) {
    return loadFailure(error);
  }
}

/** The PDF response from the API, or the status to answer with. */
export async function fetchHandoverPdf(
  accessToken: string,
  slug: string,
  handoverId: string
): Promise<Response | number> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return 404;
    return await getHandoverPdf(accessToken, orgId, handoverId);
  } catch (error) {
    if (
      error instanceof OpsApiError &&
      [401, 403, 404].includes(error.status)
    ) {
      return error.status;
    }
    return 502;
  }
}
