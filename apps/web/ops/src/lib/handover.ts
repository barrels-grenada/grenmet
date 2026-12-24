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
  takeBackHandover,
} from "@/lib/api";

/** What a 409 means for each handover write; shared with the pages' notices. */
export const HANDOVER_CONFLICTS = {
  followUp:
    "That could not be changed: somebody changed the item after you opened this page, the log is archived, or it is not an open item. Read the item as it is now.",
  create:
    "That log is archived, or this shift already has a handover. Check the list.",
  acknowledge:
    "Already acknowledged or withdrawn, or it is your own handover: someone else has to take over.",
  takeBack: "It has already been acknowledged or withdrawn.",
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
    const said = error instanceof OpsApiError ? error.detail : undefined;
    if (result.kind === "conflict") {
      return { kind: "conflict", message: said ?? conflict };
    }
    return said && (result.kind === "failed" || result.kind === "forbidden")
      ? { kind: result.kind, message: said }
      : result;
  }
}

export function changeFollowUp(
  accessToken: string,
  slug: string,
  entryId: string,
  { change, version }: { change: "open" | "close"; version: string }
) {
  return write(
    accessToken,
    slug,
    HANDOVER_CONFLICTS.followUp,
    async (orgId) => {
      const open = change === "open";
      await setLogEntryFollowUp(accessToken, orgId, entryId, open, version);
      return open ? "Marked as an open item." : "Item closed.";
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

export function takeBack(
  accessToken: string,
  slug: string,
  handoverId: string
) {
  return write(
    accessToken,
    slug,
    HANDOVER_CONFLICTS.takeBack,
    async (orgId) => {
      await takeBackHandover(accessToken, orgId, handoverId);
      return "Handover withdrawn.";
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
      logs: { id: string; name: string; archived: boolean }[];
      logId: string | null;
      handovers: OpsLogHandoverSummary[];
      /** 1 is the newest page. */
      page: number;
      hasMore: boolean;
      nextFrom: string | null;
    }
  | Refusal;

export type HandoverLoad =
  | {
      kind: "ok";
      organisationName: string;
      handover: OpsLogHandoverPublic;
    }
  | Refusal;

const PAGE_SIZE = 20;

/** The logs and one page of one log's handovers (the first open log if unnamed). */
export async function loadHandoverList(
  accessToken: string,
  slug: string,
  logId?: string,
  page = 1
): Promise<HandoverListLoad> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" };
    const orgId = membership.organisation.id;
    const logs = (await listLogs(accessToken, orgId, true)).map((l) => ({
      id: l.id,
      name: l.name,
      archived: Boolean(l.archived_at),
    }));
    const log =
      logs.find((l) => l.id === logId) ?? logs.find((l) => !l.archived);
    const at = Number.isInteger(page) && page > 0 && page <= 500 ? page : 1;
    const list = log
      ? await listHandovers(accessToken, orgId, log.id, (at - 1) * PAGE_SIZE)
      : null;
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      logs,
      logId: log?.id ?? null,
      handovers: list?.data ?? [],
      page: at,
      hasMore: list?.has_more ?? false,
      nextFrom: list?.next_period_from ?? null,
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
