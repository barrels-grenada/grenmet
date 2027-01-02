import "server-only";

import type {
  AnswerPublic,
  CaseRiskGridPublic,
  IncidentCheckUpdate,
  IncidentDetail,
  IncidentNoteCreate,
  IncidentPage,
  IncidentReopen,
  OpsLogEntryDetail,
  OpsLogEntryPage,
} from "@barrelsgd/api-client";
import {
  closeIncident,
  createIncident,
  createIncidentNote,
  createLogComment,
  createLogEntry,
  createTimelineEntry,
  getIncident,
  getLogEntry,
  listIncidentCategories,
  listIncidents,
  listLogEntries,
  listLogs,
  listMyMemberships,
  OpsApiError,
  openIncident,
  reopenIncident,
  updateIncidentCheck,
} from "@/lib/api";
import { findMembership } from "@/lib/organisations";

export interface Again {
  /** The answer that a point of an inspection has now. */
  answer?: AnswerPublic;
  /** The risk grid as it is now, when that is what changed. */
  grid?: CaseRiskGridPublic;
  now?: { label: string; text: string }[];
  /** The print of what `now` says: sent with the form, it allows the save. */
  seen?: string;
}

export type ActionResult =
  /** `to` is the page to show next, when it is not the form's own (encoded). */
  | {
      /** The person may not see the form's page any more: leave it at once. */
      gone?: true;
      kind: "ok";
      message: string;
      notice?: "opened";
      to?: string;
    }
  | { kind: "partial"; message: string }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "forbidden"; message: string; code?: "step_up_required" }
  /** Another person signed in since the form was opened. */
  | { kind: "other-person"; message: string }
  /** The form did not say who opened it, as on a page from before an update. */
  | { kind: "out-of-date"; message: string }
  /** `again` helps the person decide: what the record says now, and how to save over it. */
  | { again?: Again; kind: "conflict"; message: string }
  | { kind: "no-log"; message: string }
  /** No clear answer came back: it may be saved. */
  | { kind: "unsure"; message: string }
  /** `refused`: the post was wrong, so sending it again as it is cannot help. */
  | { kind: "failed"; message: string; refused?: true };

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

const CONFLICT =
  "The incident cannot do that now: it may be closed already, or a required checklist item is not done.";

/** The API answered no. Anything else (no answer, a broken one) is a fault. */
export function isRefusal(error: unknown): boolean {
  return (
    error instanceof OpsApiError && error.status >= 400 && error.status < 500
  );
}

export function failure(error: unknown): ActionResult {
  if (error instanceof OpsApiError) {
    if (error.status === 401) return { kind: "signed-out" };
    if (error.status === 403)
      return {
        kind: "forbidden",
        message: FORBIDDEN,
        ...(error.code === "step_up_required"
          ? { code: "step_up_required" as const }
          : {}),
      };
    if (error.status === 409) return { kind: "conflict", message: CONFLICT };
  }
  const failed = {
    kind: "failed",
    message: "That did not go through. Try again.",
  } as const;
  return isRefusal(error) ? { ...failed, refused: true } : failed;
}

export async function organisationId(accessToken: string, slug: string) {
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

export type IncidentListLoad =
  | { kind: "ok"; organisationName: string; page: IncidentPage }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "no-access" }
  | { kind: "unavailable" };

export type IncidentLoad =
  | { kind: "ok"; organisationName: string; incident: IncidentDetail }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "no-access" }
  | { kind: "unavailable" };

export async function membershipFor(accessToken: string, slug: string) {
  return findMembership(await listMyMemberships(accessToken), slug);
}

export function loadFailure(error: unknown) {
  if (error instanceof OpsApiError) {
    if (error.status === 401) return { kind: "signed-out" } as const;
    if (error.status === 403) return { kind: "no-access" } as const;
    if (error.status === 404) return { kind: "not-found" } as const;
  }
  return { kind: "unavailable" } as const;
}

/** The incident list for the organisation at `/<slug>`; a slug the person is not in is "not-found". */
export async function loadIncidentList(
  accessToken: string,
  slug: string,
  status?: "draft" | "open" | "closed"
): Promise<IncidentListLoad> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" };
    const page = await listIncidents(
      accessToken,
      membership.organisation.id,
      status
    );
    return { kind: "ok", organisationName: membership.organisation.name, page };
  } catch (error) {
    return loadFailure(error);
  }
}

/** One incident, with the same refusal handling as the list. */
export async function loadIncident(
  accessToken: string,
  slug: string,
  incidentId: string
): Promise<IncidentLoad> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" };
    const incident = await getIncident(
      accessToken,
      membership.organisation.id,
      incidentId
    );
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      incident,
    };
  } catch (error) {
    return loadFailure(error);
  }
}

/** Record a response action on an incident's timeline. */
export async function recordIncidentAction(
  accessToken: string,
  slug: string,
  incidentId: string,
  input: { text: string }
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return { kind: "not-found" };
    await createTimelineEntry(accessToken, orgId, incidentId, input);
    return { kind: "ok", message: "Action recorded." };
  } catch (error) {
    return failure(error);
  }
}

async function writeIncident(
  accessToken: string,
  slug: string,
  run: (orgId: string) => Promise<string>
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return { kind: "not-found" };
    return { kind: "ok", message: await run(orgId) };
  } catch (error) {
    return failure(error);
  }
}

export function setIncidentCheck(
  accessToken: string,
  slug: string,
  incidentId: string,
  input: IncidentCheckUpdate & { check_id: string }
) {
  return writeIncident(accessToken, slug, async (orgId) => {
    await updateIncidentCheck(accessToken, orgId, incidentId, input.check_id, {
      done: input.done,
    });
    return "Checklist updated.";
  });
}

export function addIncidentNote(
  accessToken: string,
  slug: string,
  incidentId: string,
  input: IncidentNoteCreate
) {
  return writeIncident(accessToken, slug, async (orgId) => {
    await createIncidentNote(accessToken, orgId, incidentId, input);
    return "Note added.";
  });
}

export function reopenIncidentById(
  accessToken: string,
  slug: string,
  incidentId: string,
  input: IncidentReopen
) {
  return writeIncident(accessToken, slug, async (orgId) => {
    await reopenIncident(accessToken, orgId, incidentId, input);
    return "Incident reopened.";
  });
}

/** Close an incident; FastAPI decides the permission and the checklist rule. */
export async function closeIncidentById(
  accessToken: string,
  slug: string,
  incidentId: string
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return { kind: "not-found" };
    const closed = await closeIncident(accessToken, orgId, incidentId);
    return { kind: "ok", message: `${closed.reference} is closed.` };
  } catch (error) {
    return failure(error);
  }
}

export type LogLoad =
  | {
      kind: "ok";
      organisationName: string;
      logs: { id: string; name: string }[];
      logId: string | null;
      page: OpsLogEntryPage | null;
    }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "no-access" }
  | { kind: "unavailable" };

export type LogEntryLoad =
  | { kind: "ok"; organisationName: string; entry: OpsLogEntryDetail }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "no-access" }
  | { kind: "unavailable" };

/**
 * The open logs and one log's entries for a day window. `logId` picks a log
 * (the first open one when absent or unknown); `from`/`to` are ISO instants.
 */
export async function loadLogScreen(
  accessToken: string,
  slug: string,
  filters: { logId?: string; from?: string; to?: string; q?: string }
): Promise<LogLoad> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" };
    const orgId = membership.organisation.id;
    const logs = (await listLogs(accessToken, orgId))
      .filter((l) => !l.archived_at)
      .map((l) => ({ id: l.id, name: l.name }));
    const log = logs.find((l) => l.id === filters.logId) ?? logs[0];
    const page = log
      ? await listLogEntries(accessToken, orgId, log.id, filters)
      : null;
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      logs,
      logId: log?.id ?? null,
      page,
    };
  } catch (error) {
    return loadFailure(error);
  }
}

/** One ops log entry with its comments. */
export async function loadLogEntry(
  accessToken: string,
  slug: string,
  entryId: string
): Promise<LogEntryLoad> {
  try {
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return { kind: "not-found" };
    const entry = await getLogEntry(
      accessToken,
      membership.organisation.id,
      entryId
    );
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      entry,
    };
  } catch (error) {
    return loadFailure(error);
  }
}

/** Add an update to an entry; FastAPI refuses it on a locked log. */
export async function addLogComment(
  accessToken: string,
  slug: string,
  entryId: string,
  input: { text: string }
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return { kind: "not-found" };
    await createLogComment(accessToken, orgId, entryId, input);
    return { kind: "ok", message: "Update added." };
  } catch (error) {
    return failure(error);
  }
}
