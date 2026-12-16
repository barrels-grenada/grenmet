import "server-only";

import {
  createIncident,
  createLogEntry,
  listIncidentCategories,
  listLogs,
  listMyMemberships,
  OpsApiError,
  openIncident,
} from "@/lib/api";
import { findMembership } from "@/lib/organisations";

export type ActionResult =
  | { kind: "ok"; message: string }
  | { kind: "partial"; message: string }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "forbidden"; message: string }
  | { kind: "no-log"; message: string }
  | { kind: "failed"; message: string };

export interface EntryInput {
  location?: string;
  text: string;
}

export interface IncidentInput {
  category_id?: string;
  exercise: boolean;
  location?: string;
  summary?: string;
  title: string;
}

const FORBIDDEN =
  "Your role does not allow this. Ask an administrator for access.";

function failure(error: unknown): ActionResult {
  if (error instanceof OpsApiError) {
    if (error.status === 401) return { kind: "signed-out" };
    if (error.status === 403) return { kind: "forbidden", message: FORBIDDEN };
  }
  return { kind: "failed", message: "That did not go through. Try again." };
}

async function organisationId(accessToken: string, slug: string) {
  const membership = findMembership(await listMyMemberships(accessToken), slug);
  return membership?.organisation.id ?? null;
}

/** What the forms offer: the writable logs and the incident categories. */
export async function loadFormChoices(accessToken: string, slug: string) {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return { logs: [], categories: [] };
    const [logs, categories] = await Promise.all([
      listLogs(accessToken, orgId).catch(() => []),
      listIncidentCategories(accessToken, orgId).catch(() => []),
    ]);
    return {
      logs: logs
        .filter((l) => !l.archived_at)
        .map((l) => ({ id: l.id, name: l.name })),
      categories: categories
        .filter((c) => !c.archived_at)
        .map((c) => ({ id: c.id, name: c.name })),
    };
  } catch {
    return { logs: [], categories: [] };
  }
}

/** Add an entry to the organisation's ops log (the one named, else the first open one). */
export async function addLogEntry(
  accessToken: string,
  slug: string,
  input: EntryInput & { logId?: string }
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return { kind: "not-found" };
    const logs = (await listLogs(accessToken, orgId)).filter(
      (l) => !l.archived_at
    );
    const log = input.logId ? logs.find((l) => l.id === input.logId) : logs[0];
    if (!log) {
      return {
        kind: "no-log",
        message: "There is no ops log to write to yet. Ask an administrator.",
      };
    }
    await createLogEntry(accessToken, orgId, log.id, {
      text: input.text,
      ...(input.location ? { location: input.location } : {}),
    });
    return { kind: "ok", message: `Entry added to ${log.name}.` };
  } catch (error) {
    return failure(error);
  }
}

/** Report an incident and open it, so it shows on the Now view. */
export async function reportIncident(
  accessToken: string,
  slug: string,
  input: IncidentInput
): Promise<ActionResult> {
  let orgId: string | null;
  try {
    orgId = await organisationId(accessToken, slug);
  } catch (error) {
    return failure(error);
  }
  if (!orgId) return { kind: "not-found" };
  let reference: string;
  let incidentId: string;
  try {
    const draft = await createIncident(accessToken, orgId, input);
    reference = draft.reference;
    incidentId = draft.id;
  } catch (error) {
    return failure(error);
  }
  try {
    await openIncident(accessToken, orgId, incidentId);
  } catch {
    return {
      kind: "partial",
      message: `${reference} was saved as a draft but could not be opened. Open it from the incident list.`,
    };
  }
  return { kind: "ok", message: `${reference} is open.` };
}
