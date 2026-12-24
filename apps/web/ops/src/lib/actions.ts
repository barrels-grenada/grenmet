import "server-only";

import type {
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
  listLogCategories,
  listLogEntries,
  listLogs,
  listMyMemberships,
  OpsApiError,
  openIncident,
  putIncidentWeather,
  reopenIncident,
  updateIncidentCheck,
} from "@/lib/api";
import type { Choice } from "@/lib/form-choices";
import {
  categoryChoices,
  categoryNames,
  incidentAirports,
  usedPlaces,
} from "@/lib/form-choices";
import type { WeatherForm } from "@/lib/inputs";
import { findMembership } from "@/lib/organisations";

export interface Again {
  /** The risk grid as it is now, when that is what changed. */
  grid?: CaseRiskGridPublic;
  now?: { label: string; text: string }[];
  /** The print of what `now` says: sent with the form, it allows the save. */
  seen?: string;
}

export type ActionResult =
  /** `to` is the page to show next, when it is not the form's own (encoded). */
  | { kind: "ok"; message: string; to?: string }
  | { kind: "partial"; message: string }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "forbidden"; message: string }
  /** Another person signed in since the form was opened. */
  | { kind: "other-person"; message: string }
  /** `again` helps the person decide: what the record says now, and how to save over it. */
  | { again?: Again; kind: "conflict"; message: string }
  | { kind: "no-log"; message: string }
  /** No clear answer came back: it may be saved. */
  | { kind: "unsure"; message: string }
  | { kind: "failed"; message: string };

export interface EntryInput {
  category_id?: string;
  location?: string;
  /** When it happened; the API takes the moment of sending without it. */
  occurred_at?: string;
  text: string;
}

export interface IncidentInput {
  airport?: string;
  category_id?: string;
  exercise: boolean;
  location?: string;
  occurred_at?: string;
  summary?: string;
  title: string;
}

const FORBIDDEN =
  "Your role does not allow this. Ask an administrator for access.";

const CONFLICT =
  "The incident cannot do that now: it may be closed already, or a required checklist item is not done.";

export function failure(error: unknown): ActionResult {
  if (error instanceof OpsApiError) {
    if (error.status === 401) return { kind: "signed-out" };
    if (error.status === 403) return { kind: "forbidden", message: FORBIDDEN };
    if (error.status === 409) return { kind: "conflict", message: CONFLICT };
  }
  return { kind: "failed", message: "That did not go through. Try again." };
}

export async function organisationId(accessToken: string, slug: string) {
  const membership = findMembership(await listMyMemberships(accessToken), slug);
  return membership?.organisation.id ?? null;
}

const NO_CHOICES = { airports: null, categories: [], logs: [], places: [] };

/** Extras must not hold up the Now view: without them the forms still work. */
const EXTRAS_MS = 2000;
const PLACES_BACK_MS = 30 * 24 * 60 * 60 * 1000;

function orNothing<T>(extra: Promise<T[]>): Promise<T[]> {
  const late = new Promise<T[]>((resolve) => {
    setTimeout(resolve, EXTRAS_MS, []);
  });
  return Promise.race([extra.catch(() => []), late]);
}

/** Each log takes two reads, so only the first logs get more than a name. */
const LOGS_WITH_EXTRAS = 10;

/** The names of a log's categories, archived ones too; none when the read fails. */
async function namesOfCategories(
  accessToken: string,
  orgId: string,
  logId: string
) {
  return categoryNames(
    await orNothing(listLogCategories(accessToken, orgId, logId, true))
  );
}

/** A log with its own categories, and the places its last month names. */
async function logExtras(accessToken: string, orgId: string, log: Choice) {
  const from = new Date(Date.now() - PLACES_BACK_MS).toISOString();
  const [categories, entries] = await Promise.all([
    orNothing(listLogCategories(accessToken, orgId, log.id)),
    orNothing(
      listLogEntries(accessToken, orgId, log.id, { from }).then((p) => p.data)
    ),
  ]);
  return {
    entries,
    log: {
      categories: categoryChoices(categories),
      id: log.id,
      name: log.name,
    },
  };
}

/** What the forms offer: the writable logs and the incident categories. */
export async function loadFormChoices(accessToken: string, slug: string) {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return NO_CHOICES;
    const [logs, categories] = await Promise.all([
      listLogs(accessToken, orgId).catch(() => []),
      listIncidentCategories(accessToken, orgId).catch(() => []),
    ]);
    const open = logs.filter((l) => !l.archived_at);
    const extras = await Promise.all(
      open.map((log, at) =>
        at < LOGS_WITH_EXTRAS
          ? logExtras(accessToken, orgId, log)
          : { entries: [], log: { categories: [], id: log.id, name: log.name } }
      )
    );
    return {
      airports: incidentAirports(open),
      logs: extras.map(({ log }) => log),
      places: usedPlaces(extras.flatMap(({ entries }) => entries)),
      categories: categories
        .filter((c) => !c.archived_at)
        .map((c) => ({ id: c.id, name: c.name })),
    };
  } catch {
    return NO_CHOICES;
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
      ...(input.category_id ? { category_id: input.category_id } : {}),
      ...(input.location ? { location: input.location } : {}),
      ...(input.occurred_at ? { occurred_at: input.occurred_at } : {}),
    });
    return { kind: "ok", message: `Entry added to ${log.name}.` };
  } catch (error) {
    if (
      input.category_id &&
      error instanceof OpsApiError &&
      error.status === 422
    ) {
      return {
        kind: "conflict",
        message:
          "The entry was not added: the category is of another log or no longer in use. Choose another one, or none.",
      };
    }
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

/** Put the weather report of its time on an incident; "not-found" when there is none. */
export async function setIncidentWeather(
  accessToken: string,
  slug: string,
  incidentId: string,
  { how, ...body }: WeatherForm
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!orgId) return { kind: "not-found" };
    await putIncidentWeather(accessToken, orgId, incidentId, body);
    return { kind: "ok", message: "The weather report is on the incident." };
  } catch (error) {
    const none =
      how === "find" && error instanceof OpsApiError && error.status === 404;
    return none ? { kind: "not-found" } : failure(error);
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
      categories: Record<string, string>;
    }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "no-access" }
  | { kind: "unavailable" };

export type LogEntryLoad =
  | {
      kind: "ok";
      organisationName: string;
      entry: OpsLogEntryDetail;
      categories: Record<string, string>;
    }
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
    const categories =
      log && page?.data.some((entry) => entry.category_id)
        ? await namesOfCategories(accessToken, orgId, log.id)
        : {};
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      logs,
      logId: log?.id ?? null,
      page,
      categories,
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
    const orgId = membership.organisation.id;
    const entry = await getLogEntry(accessToken, orgId, entryId);
    const categories = entry.category_id
      ? await namesOfCategories(accessToken, orgId, entry.log_id)
      : {};
    return {
      kind: "ok",
      organisationName: membership.organisation.name,
      entry,
      categories,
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
